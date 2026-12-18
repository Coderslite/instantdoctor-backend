import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.ASSISTANT_ENABLED = 'true';
  process.env.ASSISTANT_TEST_TOOLS = 'true';
  process.env.ASSISTANT_MONTHLY_SPEND_CAP_USD = '1';
  process.env.ASSISTANT_DAILY_MESSAGE_LIMIT = '5';
  process.env.ASSISTANT_MAX_CONVERSATION_TOKENS = '5000';
  process.env.ASSISTANT_PRICE_INPUT_PER_MTOK_USD = '0.1';
  process.env.ASSISTANT_PRICE_OUTPUT_PER_MTOK_USD = '0.5';
});

import { closeDatabase, db } from '../../src/db/client.js';
import * as s from '../../src/db/schema/index.js';
import { newId } from '../../src/lib/ids.js';
import { clearAnswerCache } from '../../src/modules/assistant/assistant.engine.js';
import { setAssistantFlags } from '../../src/modules/assistant/assistant.flags.js';
import { inAppGreeting, mamaCaresCheckIn, runOutreachPushes } from '../../src/modules/assistant/assistant.outreach.js';
import {
  setProviderForTests,
  type AssistantProvider,
  type ProviderRequest,
  type ProviderResponse,
} from '../../src/modules/assistant/assistant.provider.js';
import { reconcileOfferPurchases } from '../../src/modules/assistant/assistant.sales.js';
import { runTool } from '../../src/modules/assistant/assistant.tools.js';
import { adminToken, api, auth, createDoctor, createPackage, createUser, inHours, resetDatabase } from '../helpers.js';

afterAll(() => closeDatabase());

const REFUSAL =
  'I can only help with the Instant Doctor app. For questions about your health, you can book a consultation with a doctor, and I can show you how.';
const v1 = (path: string) => `/api/v1${path}`;
const as = (token: string) => ({
  get: (path: string) => api().get(v1(path)).set(auth(token)),
  post: (path: string, body?: object) => api().post(v1(path)).set(auth(token)).send(body ?? {}),
  put: (path: string, body: object) => api().put(v1(path)).set(auth(token)).send(body),
  patch: (path: string, body: object) => api().patch(v1(path)).set(auth(token)).send(body),
  delete: (path: string) => api().delete(v1(path)).set(auth(token)),
});

/** Scripted model: each call takes the next step. Records every request. */
class FakeProvider implements AssistantProvider {
  readonly name = 'fake';
  readonly model = 'fake-small';
  calls: ProviderRequest[] = [];
  constructor(private steps: Array<(req: ProviderRequest) => ProviderResponse>) {}
  async complete(req: ProviderRequest) {
    this.calls.push(structuredClone(req));
    const step = this.steps.shift();
    if (!step) throw new Error('No scripted step left');
    return step(req);
  }
}
const usage = { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 };
const say = (text: string) => (): ProviderResponse => ({ content: [{ type: 'text', text }], stopReason: 'end', usage });
const callTool = (name: string, input: object) => (): ProviderResponse => ({
  content: [{ type: 'tool_use', id: `tu_${name}`, name, input }],
  stopReason: 'tool_use',
  usage,
});

async function article(slug: string, title: string, body: string, keywords: string[] = [], scope: 'all' | 'instant_doctor' | 'mama_cares' = 'all') {
  const id = newId();
  await db.insert(s.assistantKnowledgeArticles).values({
    id,
    slug,
    scope,
    title,
    body,
    keywords,
    status: 'published',
    reviewerName: 'Product reviewer',
    reviewedAt: new Date(),
    publishedAt: new Date(),
  });
  return id;
}

const send = (token: string, text: string, app = 'instant_doctor', conversationId?: string) =>
  as(token).post('/assistant/messages', { app, text, ...(conversationId ? { conversationId } : {}) });

beforeEach(async () => {
  await resetDatabase();
  clearAnswerCache();
  setProviderForTests(null);
  await setAssistantFlags({ assistant: true, outreach: true, sales: true, mama_cares_assistant: true });
});

describe('switches', () => {
  it('answers nothing with the flags off, and says so in /assistant/config', async () => {
    await setAssistantFlags({ assistant: false, mama_cares_assistant: false, outreach: false, sales: false });
    const user = await createUser();
    expect((await send(user.token, 'How do I book?')).status).toBe(404);
    expect((await as(user.token).get('/assistant/greeting')).status).toBe(404);
    expect((await api().post(v1('/assistant/public/ask')).send({ text: 'hi' })).status).toBe(404);
    const config = await api().get(v1('/assistant/config'));
    expect(config.body).toMatchObject({ enabled: false, mamaCares: false, outreach: false, sales: false });
    // Privacy always works.
    expect((await as(user.token).put('/assistant/consent', { marketing: false })).status).toBe(200);
    expect((await as(user.token).delete('/assistant/data')).status).toBe(200);
  });

  it('turns on one app without the other', async () => {
    await setAssistantFlags({ assistant: false, mama_cares_assistant: true });
    const user = await createUser();
    expect((await send(user.token, 'Where is the kick counter?', 'mama_cares')).status).toBe(201);
    expect((await send(user.token, 'How do I book?')).status).toBe(404);
  });
});

describe('safety rules run before any model call', () => {
  it('emergencies get the emergency reply and never reach the model, even past the daily limit or with staff on the chat', async () => {
    const fake = new FakeProvider([]);
    setProviderForTests(fake);
    const user = await createUser();
    const res = await send(user.token, 'How do I book? I have chest pain');
    expect(res.status).toBe(201);
    expect(res.body.reply).toMatchObject({ kind: 'emergency', aiGenerated: false, automated: true });
    expect(res.body.reply.body).toContain('112');
    expect(res.body.reply.actions).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'call_emergency', value: '112' }), expect.objectContaining({ type: 'handoff' })]));
    expect(fake.calls).toHaveLength(0);
    // No outreach to someone who had an emergency.
    expect((await as(user.token).get('/assistant/consent')).body.outreach.allowed).toBe(false);

    for (let i = 0; i < 6; i++) await send(user.token, 'hello');
    const limited = await send(user.token, 'what is the weather');
    expect(limited.body.reply.kind).toBe('limit');
    const stillSafe = await send(user.token, 'my water just broke');
    expect(stillSafe.body.reply.kind).toBe('emergency');
    expect(fake.calls).toHaveLength(0);
  });

  it('health questions get the exact refusal and no model call', async () => {
    const fake = new FakeProvider([]);
    setProviderForTests(fake);
    const user = await createUser();
    for (const q of ['Can I take paracetamol?', 'What does my blood test result mean?', 'Is 140/90 normal?']) {
      const res = await send(user.token, q);
      expect(res.body.reply).toMatchObject({ kind: 'health_refusal', body: REFUSAL, aiGenerated: false });
    }
    expect(fake.calls).toHaveLength(0);
  });

  it('replaces a model answer that strays into health advice', async () => {
    setProviderForTests(new FakeProvider([say('Take 500mg of paracetamol twice a day.')]));
    const user = await createUser();
    const res = await send(user.token, 'tell me something about the app experience');
    expect(res.body.reply).toMatchObject({ kind: 'health_refusal', body: REFUSAL });
  });
});

describe('answers', () => {
  it('answers an app question from a published article, with a citation and no model call', async () => {
    const fake = new FakeProvider([]);
    setProviderForTests(fake);
    const articleId = await article('refunds', 'Refunds', 'If a consultation is cancelled, the refund goes to your wallet.', ['refund', 'money back']);
    await db.insert(s.assistantKnowledgeArticles).values({ id: newId(), slug: 'draft-one', title: 'Refund secrets', body: 'Not reviewed yet.', status: 'draft' });
    const user = await createUser();
    const res = await send(user.token, 'How do I get a refund?');
    expect(res.body.reply).toMatchObject({ kind: 'answer', aiGenerated: false });
    expect(res.body.reply.body).toContain('wallet');
    expect(res.body.reply.citations).toEqual([expect.objectContaining({ articleId, slug: 'refunds', version: 1 })]);
    expect(fake.calls).toHaveLength(0);
  });

  it('calls the model only when nothing else answers, logs its cost by feature, and caches the answer', async () => {
    await article('payments', 'Payments', 'You can pay by card or bank transfer.', ['card', 'transfer']);
    const fake = new FakeProvider([callTool('search_knowledge_base', { query: 'pay' }), say('You can pay by card or bank transfer.')]);
    setProviderForTests(fake);
    const user = await createUser();
    const res = await send(user.token, 'what options exist for settling up');
    expect(res.body.reply).toMatchObject({ kind: 'answer', aiGenerated: true, body: 'You can pay by card or bank transfer.' });
    expect(res.body.reply.citations[0]).toMatchObject({ slug: 'payments' });
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[0]!.system).toContain(REFUSAL);
    expect(fake.calls[0]!.maxTokens).toBeGreaterThan(0);
    const rows = await db.select().from(s.assistantTokenUsage);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ feature: 'support', provider: 'fake', model: 'fake-small', inputTokens: 1000, outputTokens: 100 });
    // 1000 in at $0.10/M + 100 out at $0.50/M = $0.00015 per call.
    expect(rows.reduce((sum, r) => sum + r.costUsd, 0)).toBeCloseTo(0.0003, 6);
    const [conv] = await db.select().from(s.assistantConversations).where(eq(s.assistantConversations.id, res.body.conversation.id));
    expect(conv!.tokensUsed).toBe(2200);

    // The same question from someone else comes from the cache.
    const other = await createUser();
    const again = await send(other.token, 'What options exist for settling up?');
    expect(again.body.reply.body).toBe('You can pay by card or bank transfer.');
    expect(fake.calls).toHaveLength(2);
  });

  it('falls back to articles, feedback and a person when the monthly spend cap is reached, without breaking', async () => {
    await article('booking', 'Booking a doctor', 'Tap Talk to a doctor on Home.', ['book']);
    await db.insert(s.assistantTokenUsage).values({ id: newId(), app: 'instant_doctor', feature: 'support', provider: 'fake', model: 'fake-small', costUsd: 1.5 });
    const fake = new FakeProvider([say('should not be used')]);
    setProviderForTests(fake);
    const user = await createUser();
    const res = await send(user.token, 'something unusual about my experience');
    expect(res.status).toBe(201);
    expect(res.body.reply.kind).toBe('fallback');
    expect(res.body.reply.actions).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'handoff' }), expect.objectContaining({ type: 'feedback' }), expect.objectContaining({ type: 'faq', value: 'booking' })]),
    );
    expect(fake.calls).toHaveLength(0);
    // Rules and articles still work.
    expect((await send(user.token, 'I have chest pain')).body.reply.kind).toBe('emergency');
    const admin = await adminToken();
    const dash = await as(admin).get('/admin/assistant/dashboard');
    expect(dash.body.cost).toMatchObject({ capReached: true, monthlyCapUsd: 1 });
  });

  it('stops calling the model once a conversation passes its token cap', async () => {
    const fake = new FakeProvider([say('first answer'), say('second answer')]);
    setProviderForTests(fake);
    const user = await createUser();
    const first = await send(user.token, 'tell me about the experience');
    await db.update(s.assistantConversations).set({ tokensUsed: 6000 }).where(eq(s.assistantConversations.id, first.body.conversation.id));
    const second = await send(user.token, 'and another thing entirely', 'instant_doctor', first.body.conversation.id);
    expect(second.body.reply.kind).toBe('fallback');
    expect(fake.calls).toHaveLength(1);
  });

  it('a Mama Cares user asking how to use a screen gets navigation, not health information', async () => {
    const fake = new FakeProvider([]);
    setProviderForTests(fake);
    const user = await createUser();
    const res = await send(user.token, 'Where do I log my symptoms in the app?', 'mama_cares');
    expect(res.body.reply.kind).toBe('answer');
    expect(res.body.reply.body).toContain('Health tab');
    expect(res.body.reply.actions).toEqual([expect.objectContaining({ type: 'navigate', value: 'health' })]);
    const health = await send(user.token, 'Is it normal to have cramps at 8 weeks pregnant?', 'mama_cares');
    expect(health.body.reply.body).toBe(REFUSAL.replace('Instant Doctor', 'Mama Cares'));
    const onboarding = await as(user.token).get('/assistant/onboarding?app=mama_cares');
    expect(onboarding.body.steps.map((s: { key: string }) => s.key)).toEqual(['profile', 'appointments', 'records', 'tools', 'care_team', 'emergency']);
    expect(fake.calls).toHaveLength(0);
  });
});

describe('scope: a user only ever reads their own data', () => {
  it('tools read only the signed-in user, and refuse a user id from the model', async () => {
    const a = await createUser({ firstName: 'Ada' });
    const b = await createUser({ firstName: 'Bola' });
    const doctor = await createDoctor({ firstName: 'Chi' });
    const pkg = await createPackage();
    for (const [u, label] of [[a, 'A visit'], [b, 'B visit']] as const)
      await db.insert(s.appointments).values({
        id: newId(),
        userId: u.id,
        doctorId: doctor.id,
        symptoms: ['private symptom'],
        complaint: 'private complaint',
        packageId: pkg,
        packageLabel: label,
        startTime: inHours(24),
        endTime: inHours(25),
        price: 10,
      });
    const conversationId = newId();
    await db.insert(s.assistantConversations).values({ id: conversationId, userId: a.id, app: 'instant_doctor' });
    const [conv] = await db.select().from(s.assistantConversations).where(eq(s.assistantConversations.id, conversationId));
    const ctx = { userId: a.id, app: 'instant_doctor' as const, conversation: conv!, citations: [], usedAccountData: false, handedOff: false };
    const mine = JSON.parse((await runTool('get_my_appointments', {}, ctx)).content);
    expect(mine.appointments.map((x: { type: string }) => x.type)).toEqual(['A visit']);
    expect(JSON.stringify(mine)).not.toMatch(/private/);
    const forged = await runTool('get_my_appointments', { userId: b.id }, ctx);
    expect(forged.isError).toBe(true);
    const account = JSON.parse((await runTool('get_my_account_status', {}, ctx)).content);
    expect(account.found).toBe(true);
    expect((await runTool('get_my_account_status', { user_id: b.id }, ctx)).isError).toBe(true);
  });

  it("one user can't read another's conversation", async () => {
    const a = await createUser();
    const b = await createUser();
    const res = await send(a.token, 'hello');
    expect((await as(b.token).get(`/assistant/conversations/${res.body.conversation.id}`)).status).toBe(404);
    expect((await send(b.token, 'hello', 'instant_doctor', res.body.conversation.id)).status).toBe(404);
    expect((await as(a.token).get(`/assistant/conversations/${res.body.conversation.id}`)).status).toBe(200);
  });
});

describe('handoff to a person', () => {
  it('shows in the admin inbox with transcript, account and reason; the staff reply reaches the user, labelled; the AI goes quiet', async () => {
    const fake = new FakeProvider([]);
    setProviderForTests(fake);
    const user = await createUser({ firstName: 'Ada', lastName: 'Obi' });
    const ask = await send(user.token, 'Can I speak to a real person?');
    expect(ask.body.reply.kind).toBe('handoff');
    const admin = await adminToken('support');
    const queue = await as(admin).get('/admin/assistant/conversations?handoff=open');
    expect(queue.body.items).toHaveLength(1);
    expect(queue.body.items[0]).toMatchObject({ user: { name: 'Ada Obi' }, handoff: { reason: 'user_request', status: 'open' } });
    expect(queue.body.items[0].handoff.waitingSeconds).toBeGreaterThanOrEqual(0);
    const id = queue.body.items[0].id;
    const detail = await as(admin).get(`/admin/assistant/conversations/${id}`);
    expect(detail.body.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant']);
    expect(detail.body.accountStatus).toMatchObject({ found: true });

    const reply = await as(admin).post(`/admin/assistant/conversations/${id}/messages`, { body: 'Hi Ada, I can help.' });
    expect(reply.status).toBe(201);
    expect(reply.body).toMatchObject({ role: 'staff', aiGenerated: false, automated: false });
    const mine = await as(user.token).get('/assistant/conversation');
    expect(mine.body.messages.at(-1)).toMatchObject({ role: 'staff', body: 'Hi Ada, I can help.' });
    const [handoff] = await db.select().from(s.assistantHandoffs);
    expect(handoff!.firstResponseAt).not.toBeNull();
    expect(handoff!.status).toBe('assigned');

    // A person has taken over: the assistant does not answer.
    const next = await send(user.token, 'thanks, my payment failed', 'instant_doctor', id);
    expect(next.body.reply).toBeNull();
    // ...except an emergency.
    expect((await send(user.token, 'I have chest pain', 'instant_doctor', id)).body.reply.kind).toBe('emergency');

    await as(admin).post(`/admin/assistant/handoffs/${handoff!.id}/resolve`);
    const [conv] = await db.select().from(s.assistantConversations).where(eq(s.assistantConversations.id, id));
    expect(conv).toMatchObject({ mode: 'ai', status: 'open' });
  });

  it('take-over and release', async () => {
    const user = await createUser();
    const res = await send(user.token, 'hello');
    const admin = await adminToken();
    const taken = await as(admin).post(`/admin/assistant/conversations/${res.body.conversation.id}/take-over`);
    expect(taken.body.conversation.mode).toBe('staff');
    const released = await as(admin).post(`/admin/assistant/conversations/${res.body.conversation.id}/release`);
    expect(released.body.conversation.mode).toBe('ai');
  });

  it('distress and complaints go to a person and stop all outreach', async () => {
    const user = await createUser();
    const res = await send(user.token, 'This app is useless, I was charged twice');
    expect(res.body.reply.kind).toBe('handoff');
    const [handoff] = await db.select().from(s.assistantHandoffs);
    expect(handoff!.reason).toBe('complaint');
    expect((await as(user.token).get('/assistant/consent')).body.outreach.allowed).toBe(false);
    // The user can't be talked back into outreach by the assistant.
    await as(user.token).put('/assistant/consent', { outreach: true, source: 'assistant' });
    expect((await as(user.token).get('/assistant/consent')).body.outreach.allowed).toBe(false);
  });

  it('changing one switch leaves the others as they were', async () => {
    const owner = await adminToken('admin');
    await as(owner).put('/admin/assistant/flags', { assistant: true, outreach: false, sales: false, mama_cares_assistant: false });
    const res = await as(owner).put('/admin/assistant/flags', { mama_cares_assistant: true });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ assistant: true, outreach: false, sales: false, mama_cares_assistant: true });
    expect((await as(owner).put('/admin/assistant/flags', { assistant: false })).body.mama_cares_assistant).toBe(true);
  });

  it("support can't change the switches; marketing sees numbers, not transcripts", async () => {
    const support = await adminToken('support');
    expect((await as(support).put('/admin/assistant/flags', { sales: false })).status).toBe(403);
    const marketer = await adminToken('marketer');
    expect((await as(marketer).get('/admin/assistant/dashboard')).status).toBe(200);
    expect((await as(marketer).get('/admin/assistant/conversations')).status).toBe(403);
    expect((await as(marketer).get('/admin/assistant/feedback')).status).toBe(403);
  });
});

describe('feedback survey', () => {
  it('is offered once, can be dismissed for good, and reaches the admin report with filters and export', async () => {
    const user = await createUser({ createdAt: new Date(Date.now() - 3 * 86_400_000) });
    expect((await as(user.token).get('/assistant/feedback/prompt')).body.show).toBe(true);
    const sent = await as(user.token).post('/assistant/feedback', {
      app: 'instant_doctor',
      source: 'survey',
      reasons: ['price', 'just_exploring'],
      comment: 'Too expensive for me right now',
    });
    expect(sent.status).toBe(201);
    expect((await as(user.token).get('/assistant/feedback/prompt')).body.show).toBe(false);
    // Contact consent is off unless ticked.
    expect((await as(user.token).get('/assistant/consent')).body.surveyContact).toBeNull();

    const other = await createUser({ createdAt: new Date(Date.now() - 3 * 86_400_000) });
    await as(other.token).post('/assistant/feedback/dismiss', { app: 'instant_doctor', source: 'survey' });
    expect((await as(other.token).get('/assistant/feedback/prompt')).body.show).toBe(false);

    const fresh = await createUser();
    expect((await as(fresh.token).get('/assistant/feedback/prompt')).body.show).toBe(false); // joined today

    const admin = await adminToken();
    const list = await as(admin).get('/admin/assistant/feedback?reason=price&q=expensive');
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({ reasons: ['price', 'just_exploring'], contactConsent: false, user: { email: null } });
    const summary = await as(admin).get('/admin/assistant/feedback/summary');
    expect(summary.body).toMatchObject({ submitted: 1, dismissed: 1, reasons: { price: 1, just_exploring: 1, technical_problem: 0 } });
    const csv = await as(admin).get('/admin/assistant/feedback/export');
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text.split('\n')).toHaveLength(2);
    expect(csv.text).toContain('Too expensive');
  });
});

describe('sales offers', () => {
  it('never without marketing consent; real price; once a week; stops the moment consent is withdrawn; purchase verified on the backend', async () => {
    const user = await createUser({ country: 'NG', currency: 'NGN' });
    expect((await as(user.token).get('/assistant/offer')).body.offer).toBeNull();

    await as(user.token).put('/assistant/consent', { marketing: true, source: 'signup' });
    const shown = await as(user.token).get('/assistant/offer');
    expect(shown.body.offer).toMatchObject({ key: 'family_care', price: { amount: 5000, currency: 'NGN' }, dismissLabel: 'Not now' });
    expect(shown.body.offer.body).toContain('5,000');
    expect(shown.body.offer.body).not.toMatch(/pregnan|baby|result|safe|guarantee|waiting/i);
    // Once a week.
    expect((await as(user.token).get('/assistant/offer')).body.offer).toBeNull();

    const accepted = await as(user.token).post('/assistant/offers/family_care/respond', { app: 'instant_doctor', event: 'accepted' });
    expect(accepted.body).toEqual({ recorded: 'accepted', route: 'family_care' });
    // A payment the client claims is not enough: only a verified (succeeded) payment counts.
    const payment = { userId: user.id, purpose: 'family_subscription' as const, provider: 'paystack' as const, baseAmount: 5000, amount: 5000, currency: 'NGN', amountMinor: 500000 };
    await db.insert(s.payments).values({ id: newId(), reference: 'pending-ref', status: 'pending', ...payment });
    expect(await reconcileOfferPurchases()).toBe(0);
    await db.insert(s.payments).values({ id: newId(), reference: 'paid-ref', status: 'succeeded', paidAt: new Date(Date.now() + 1000), ...payment });
    expect(await reconcileOfferPurchases()).toBe(1);
    expect(await reconcileOfferPurchases()).toBe(0);

    // A week later, but consent withdrawn: nothing, on the very next request.
    await db.update(s.assistantSalesEvents).set({ createdAt: new Date(Date.now() - 8 * 86_400_000) }).where(eq(s.assistantSalesEvents.event, 'shown'));
    await as(user.token).put('/assistant/consent', { marketing: false });
    expect((await as(user.token).get('/assistant/offer')).body.offer).toBeNull();

    const admin = await adminToken();
    const dash = await as(admin).get('/admin/assistant/dashboard');
    expect(dash.body.sales.byEvent).toMatchObject({ shown: 1, accepted: 1, purchased: 1 });
  });

  it('no offer during a support problem, and none with the sales flag off', async () => {
    const user = await createUser({ country: 'NG' });
    await as(user.token).put('/assistant/consent', { marketing: true, source: 'signup' });
    await send(user.token, 'my payment failed');
    expect((await as(user.token).get('/assistant/offer')).body.offer).toBeNull();
    const other = await createUser({ country: 'NG' });
    await as(other.token).put('/assistant/consent', { marketing: true, source: 'signup' });
    await setAssistantFlags({ sales: false });
    expect((await as(other.token).get('/assistant/offer')).body.offer).toBeNull();
  });
});

describe('outreach', () => {
  const LAGOS = 'Africa/Lagos';
  const lagos = (hour: number) => new Date(Date.UTC(2026, 11, 18, hour - 1, 0)); // Lagos is UTC+1

  it('greets a new user in the app, never in quiet hours, at most weekly, stopping after two unanswered', async () => {
    const user = await createUser();
    expect(await inAppGreeting(user.id, 'instant_doctor', lagos(21), LAGOS)).toBeNull();
    const first = await inAppGreeting(user.id, 'instant_doctor', lagos(10), LAGOS);
    expect(first).not.toBeNull();
    const [greeting] = await db.select().from(s.assistantMessages).where(eq(s.assistantMessages.conversationId, first!));
    expect(greeting).toMatchObject({ role: 'assistant', kind: 'greeting', aiGenerated: false });
    expect(greeting!.body.startsWith('Automated assistant:')).toBe(true);
    expect(await inAppGreeting(user.id, 'instant_doctor', lagos(11), LAGOS)).toBeNull(); // weekly cap

    const DAY = 86_400_000;
    await db.update(s.assistantOutreachEvents).set({ createdAt: new Date(lagos(10).getTime() - 8 * DAY) });
    expect(await inAppGreeting(user.id, 'instant_doctor', lagos(10), LAGOS)).not.toBeNull(); // second
    await db.update(s.assistantOutreachEvents).set({ createdAt: new Date(lagos(10).getTime() - 9 * DAY) });
    expect(await inAppGreeting(user.id, 'instant_doctor', lagos(10), LAGOS)).toBeNull(); // two unanswered: stop
  });

  it('a reply resets the count; an opt-out stops it at once; booking stops it', async () => {
    const user = await createUser();
    expect(await inAppGreeting(user.id, 'instant_doctor', lagos(10), LAGOS)).not.toBeNull();
    const reply = await send(user.token, 'STOP');
    expect(reply.body.reply.kind).toBe('opt_out');
    await db.update(s.assistantOutreachEvents).set({ createdAt: new Date(lagos(10).getTime() - 30 * 86_400_000) });
    expect(await inAppGreeting(user.id, 'instant_doctor', lagos(10), LAGOS)).toBeNull();
    const [event] = await db.select().from(s.assistantOutreachEvents);
    expect(event!.status).toBe('replied');

    const booked = await createUser();
    const doctor = await createDoctor();
    await db.insert(s.appointments).values({
      id: newId(),
      userId: booked.id,
      doctorId: doctor.id,
      symptoms: [],
      packageLabel: 'Standard',
      startTime: inHours(24),
      endTime: inHours(25),
      price: 10,
    });
    expect(await inAppGreeting(booked.id, 'instant_doctor', lagos(10), LAGOS)).toBeNull();
  });

  it('Mama Cares checks in once, a day after joining, with the feedback form and a person one tap away', async () => {
    await setAssistantFlags({ outreach: true, mama_cares_assistant: true });
    const DAY = 86_400_000;
    const fresh = await createUser({ createdAt: new Date(lagos(10).getTime() - DAY / 2) });
    expect(await mamaCaresCheckIn(fresh.id, lagos(10), LAGOS)).toBeNull(); // joined less than a day ago

    const mother = await createUser({ createdAt: new Date(lagos(10).getTime() - 2 * DAY) });
    expect(await mamaCaresCheckIn(mother.id, lagos(21), LAGOS)).toBeNull(); // quiet hours
    const id = await mamaCaresCheckIn(mother.id, lagos(10), LAGOS);
    const [message] = await db.select().from(s.assistantMessages).where(eq(s.assistantMessages.conversationId, id!));
    expect(message!.body.startsWith('Automated assistant:')).toBe(true);
    expect(message!.actions!.map((a) => a.type)).toEqual(['feedback', 'handoff']);
    expect(await mamaCaresCheckIn(mother.id, new Date(lagos(10).getTime() + 30 * DAY), LAGOS)).toBeNull(); // only ever once

    const answered = await createUser({ createdAt: new Date(lagos(10).getTime() - 2 * DAY) });
    await as(answered.token).post('/assistant/feedback', { app: 'mama_cares', source: 'onboarding', reasons: ['hard_to_use'] });
    expect(await mamaCaresCheckIn(answered.id, lagos(10), LAGOS)).toBeNull(); // already told us

    await setAssistantFlags({ outreach: false });
    const later = await createUser({ createdAt: new Date(lagos(10).getTime() - 2 * DAY) });
    expect(await mamaCaresCheckIn(later.id, lagos(10), LAGOS)).toBeNull(); // outreach switched off
  });

  it('"thank you" while waiting for a person says the team will reply, instead of starting over', async () => {
    const user = await createUser();
    const first = await send(user.token, 'I need human help');
    const id = first.body.conversation.id;
    const thanks = await send(user.token, 'Thank you', 'instant_doctor', id);
    expect(thanks.body.reply.body).toMatch(/person from our team will reply/);
    const other = await createUser();
    expect((await send(other.token, 'thanks')).body.reply.body).toMatch(/^You're welcome/);
  });

  it('a problem report always offers the feedback form and a person', async () => {
    const user = await createUser();
    const res = await send(user.token, 'the payment page is not working');
    const types = res.body.reply.actions.map((a: { type: string }) => a.type);
    expect(types).toEqual(expect.arrayContaining(['feedback', 'handoff']));
  });

  it('pushes only to Instant Doctor users who have the assistant, a push token and no outreach this week', async () => {
    const withApp = await createUser({ fcmToken: 'token-a' });
    await db.insert(s.assistantConversations).values({ id: newId(), userId: withApp.id, app: 'instant_doctor', timeZone: LAGOS });
    await createUser({ fcmToken: 'token-b' }); // never opened the assistant: old app, no push
    const noZone = await createUser({ fcmToken: 'token-c' });
    await db.insert(s.assistantConversations).values({ id: newId(), userId: noZone.id, app: 'instant_doctor' }); // zone unknown: no push
    expect(await runOutreachPushes(lagos(22))).toBe(0); // quiet hours
    expect(await runOutreachPushes(lagos(10))).toBe(1);
    expect(await runOutreachPushes(lagos(11))).toBe(0);
    const events = await db.select().from(s.assistantOutreachEvents);
    expect(events).toEqual([expect.objectContaining({ userId: withApp.id, channel: 'push' })]);
  });

  it('follows each person\'s own clock, wherever they are', async () => {
    const at = new Date(Date.UTC(2026, 11, 18, 21, 0)); // 22:00 in Lagos, 16:00 in New York, 06:00 in Tokyo
    const lagosUser = await createUser();
    expect(await inAppGreeting(lagosUser.id, 'instant_doctor', at, 'Africa/Lagos')).toBeNull();
    const nyUser = await createUser();
    expect(await inAppGreeting(nyUser.id, 'instant_doctor', at, 'America/New_York')).not.toBeNull();
    const tokyoUser = await createUser();
    expect(await inAppGreeting(tokyoUser.id, 'instant_doctor', at, 'Asia/Tokyo')).toBeNull();

    // Pushes: the same moment reaches New York, not Lagos.
    const DAY = 86_400_000;
    const pushNy = await createUser({ fcmToken: 'ny' });
    const pushLagos = await createUser({ fcmToken: 'lagos' });
    await db.insert(s.assistantConversations).values([
      { id: newId(), userId: pushNy.id, app: 'instant_doctor', timeZone: 'America/New_York' },
      { id: newId(), userId: pushLagos.id, app: 'instant_doctor', timeZone: 'Africa/Lagos' },
    ]);
    expect(await runOutreachPushes(new Date(at.getTime() + DAY))).toBe(1);
    const pushed = await db.select().from(s.assistantOutreachEvents).where(eq(s.assistantOutreachEvents.channel, 'push'));
    expect(pushed.map((e) => e.userId)).toEqual([pushNy.id]);
  });

  it('keeps the time zone the app sends, and ignores one that is not real', async () => {
    const user = await createUser();
    await send(user.token, 'How do I book?').set('X-Timezone', 'Europe/London');
    const [conversation] = await db.select().from(s.assistantConversations).where(eq(s.assistantConversations.userId, user.id));
    expect(conversation!.timeZone).toBe('Europe/London');
    await as(user.token).get('/assistant/unread?app=instant_doctor').set('X-Timezone', 'Not/AZone');
    const [after] = await db.select().from(s.assistantConversations).where(eq(s.assistantConversations.userId, user.id));
    expect(after!.timeZone).toBe('Europe/London');
  });

  it('test tool: an admin sends the Mama Cares check-in to one account now', async () => {
    const admin = await adminToken('support');
    const mother = await createUser(); // joined just now: the normal rules would wait a day
    const res = await api().post(v1('/admin/assistant/test/check-in')).set(auth(admin)).send({ email: `${mother.id}@test.local` });
    expect(res.status).toBe(201);
    const [message] = await db.select().from(s.assistantMessages).where(eq(s.assistantMessages.conversationId, res.body.conversationId));
    expect(message!.body).toMatch(/^Automated assistant:/);
    expect(message!.actions!.map((a) => a.type)).toEqual(['feedback', 'handoff']);
    expect((await as(mother.token).get('/assistant/unread?app=mama_cares')).body.unread).toBe(1);
    // Again, for another round of testing.
    expect((await api().post(v1('/admin/assistant/test/check-in')).set(auth(admin)).send({ email: `${mother.id}@test.local` })).status).toBe(201);

    expect((await api().post(v1('/admin/assistant/test/check-in')).set(auth(admin)).send({ email: 'nobody@example.com' })).status).toBe(404);
    await setAssistantFlags({ mama_cares_assistant: false });
    expect((await api().post(v1('/admin/assistant/test/check-in')).set(auth(admin)).send({ email: `${mother.id}@test.local` })).status).toBe(409);
  });
});

describe('knowledge base admin', () => {
  it('drafts need a named reviewer to publish; edits make a new version back in draft; clinical content is refused', async () => {
    const admin = await adminToken('support');
    const created = await as(admin).post('/admin/assistant/articles', {
      slug: 'video-calls',
      scope: 'instant_doctor',
      title: 'Video call problems',
      body: 'Allow the camera and microphone when your phone asks.',
      keywords: ['camera', 'sound'],
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ status: 'draft', version: 1, reviewerName: null });
    expect((await as(admin).post(`/admin/assistant/articles/${created.body.id}/publish`, {})).status).toBe(400);
    const published = await as(admin).post(`/admin/assistant/articles/${created.body.id}/publish`, { reviewerName: 'Product: T. Ade' });
    expect(published.body).toMatchObject({ status: 'published', reviewerName: 'Product: T. Ade' });
    const edited = await as(admin).patch(`/admin/assistant/articles/${created.body.id}`, { body: 'Allow the camera and microphone, then rejoin.' });
    expect(edited.body).toMatchObject({ status: 'draft', version: 2, reviewerName: null });
    const clinical = await as(admin).post('/admin/assistant/articles', {
      slug: 'dosing',
      title: 'Dosing',
      body: 'Take 500mg of paracetamol every six hours.',
    });
    expect(clinical.status).toBe(422);
    expect(clinical.body.error.code).toBe('CLINICAL_CONTENT');
  });
});

describe('landing help widget', () => {
  it('answers from rules and articles only, storing nothing', async () => {
    const fake = new FakeProvider([]);
    setProviderForTests(fake);
    await article('download', 'Getting the app', 'Download Instant Doctor from the App Store or Google Play.', ['download', 'install']);
    const ask = (text: string) => api().post(v1('/assistant/public/ask')).send({ text });
    expect((await ask('How do I download the app?')).body).toMatchObject({ kind: 'answer', citations: [expect.objectContaining({ slug: 'download' })] });
    expect((await ask('I have chest pain')).body.kind).toBe('emergency');
    expect((await ask('what dose of paracetamol')).body.body).toBe(REFUSAL);
    expect(fake.calls).toHaveLength(0);
    expect(await db.select().from(s.assistantConversations)).toHaveLength(0);
  });
});

describe('deletion', () => {
  it("deletes the user's transcripts and feedback, keeps consent so opt-outs still hold", async () => {
    const user = await createUser({ createdAt: new Date(Date.now() - 3 * 86_400_000) });
    await send(user.token, 'stop');
    await as(user.token).post('/assistant/feedback', { app: 'instant_doctor', reasons: ['other'] });
    const res = await as(user.token).delete('/assistant/data');
    expect(res.body).toMatchObject({ deleted: true, conversations: 1, feedbackReports: 1 });
    expect(await db.select().from(s.assistantMessages)).toHaveLength(0);
    expect((await as(user.token).get('/assistant/consent')).body.outreach.allowed).toBe(false);
  });
});

describe('chat buttons are used once', () => {
  it('feedback from the check-in shows in the chat, retires the button and is saved once', async () => {
    const admin = await adminToken('support');
    const mother = await createUser();
    const sent = await api().post(v1('/admin/assistant/test/check-in')).set(auth(admin)).send({ email: `${mother.id}@test.local` });
    const conversationId = sent.body.conversationId as string;
    const body = { app: 'mama_cares', source: 'onboarding', reasons: ['hard_to_use', 'technical_problem'], comment: 'The kick counter is hard to find', conversationId };

    const first = await as(mother.token).post('/assistant/feedback', body);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ submitted: true, duplicate: false });
    expect(first.body.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant']);
    expect(first.body.messages[0].body).toContain('Something is hard to use');
    expect(first.body.messages[0].body).toContain('The kick counter is hard to find');
    expect(first.body.messages[1].body).toMatch(/tap Talk to a person/);

    const chat = await as(mother.token).get(`/assistant/conversations/${conversationId}`);
    const actions = chat.body.messages.flatMap((m: { actions: { type: string }[] | null }) => m.actions ?? []).map((a: { type: string }) => a.type);
    expect(actions).toEqual(['handoff']); // the form button is gone; a person is still one tap away

    const again = await as(mother.token).post('/assistant/feedback', body);
    expect(again.body).toMatchObject({ submitted: true, duplicate: true, messages: [] });
    const reports = await db.select().from(s.assistantFeedbackReports).where(eq(s.assistantFeedbackReports.userId, mother.id));
    expect(reports).toHaveLength(1);
  });

  it('asking for a person retires the button, and later replies do not offer it again', async () => {
    const admin = await adminToken('support');
    const mother = await createUser();
    const sent = await api().post(v1('/admin/assistant/test/check-in')).set(auth(admin)).send({ email: `${mother.id}@test.local` });
    const conversationId = sent.body.conversationId as string;
    expect((await as(mother.token).post(`/assistant/conversations/${conversationId}/handoff`)).status).toBe(201);
    const chat = await as(mother.token).get(`/assistant/conversations/${conversationId}`);
    const actions = chat.body.messages.flatMap((m: { actions: { type: string }[] | null }) => m.actions ?? []).map((a: { type: string }) => a.type);
    expect(actions).not.toContain('handoff');
    const reply = await send(mother.token, 'the kick counter is not working', 'mama_cares', conversationId);
    expect(reply.body.reply.actions.map((a: { type: string }) => a.type)).not.toContain('handoff');
    expect((await as(mother.token).post(`/assistant/conversations/${conversationId}/handoff`)).status).toBe(200); // still only one request
  });
});
