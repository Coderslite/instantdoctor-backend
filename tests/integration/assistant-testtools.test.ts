import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.ASSISTANT_ENABLED = 'true';
  process.env.ASSISTANT_TEST_TOOLS = 'true';
});

const pushes = vi.hoisted(() => [] as Array<{ tokens: unknown[]; message: { title: string; body: string } }>);
vi.mock('../../src/integrations/push.js', () => ({
  sendPush: vi.fn(async (tokens: unknown[], message: { title: string; body: string }) => {
    pushes.push({ tokens, message });
  }),
}));

import { closeDatabase, db } from '../../src/db/client.js';
import * as s from '../../src/db/schema/index.js';
import { setAssistantFlags } from '../../src/modules/assistant/assistant.flags.js';
import { adminToken, api, auth, createUser, resetDatabase } from '../helpers.js';

/** The admin test tool: each proactive message, sent now, with what would normally stop it. */

afterAll(() => closeDatabase());
const v1 = (path: string) => `/api/v1${path}`;

beforeEach(async () => {
  await resetDatabase();
  pushes.length = 0;
  // Outreach and sales off, as before launch: the test tool still sends.
  await setAssistantFlags({ assistant: true, outreach: false, sales: false, mama_cares_assistant: true });
});

async function sendTest(body: Record<string, unknown>) {
  const admin = await adminToken('support');
  return api().post(v1('/admin/assistant/test/send')).set(auth(admin)).send(body);
}
const messagesIn = (conversationId: string) =>
  db.select().from(s.assistantMessages).where(eq(s.assistantMessages.conversationId, conversationId));

describe('assistant test tool', () => {
  it('Instant Doctor greeting: in the chat and as the outreach push, with the reasons it would not go out today', async () => {
    const user = await createUser({ fcmToken: 'instant-doctor-token' });
    const res = await sendTest({ email: `${user.id}@test.local`, kind: 'instant_doctor_greeting' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ sent: true, kind: 'instant_doctor_greeting', pushed: true });
    expect(res.body.normallyBlockedBy).toEqual(
      expect.arrayContaining(['The Outreach switch is off.', 'Their time zone is unknown, so no push (they would see it in the app).']),
    );
    const [message] = await messagesIn(res.body.conversationId);
    expect(message).toMatchObject({ kind: 'greeting', role: 'assistant' });
    expect(message!.body).toMatch(/^Automated assistant: Hi, I'm the Instant Doctor assistant/);
    expect(pushes).toEqual([
      { tokens: ['instant-doctor-token'], message: expect.objectContaining({ title: 'Instant Doctor assistant (automated)', body: expect.stringMatching(/^Need a hand/) }) },
    ]);
  });

  it('Instant Doctor offer: the real price and a working button, no push; the reasons are listed', async () => {
    const user = await createUser({ fcmToken: 'instant-doctor-token' });
    const res = await sendTest({ email: `${user.id}@test.local`, kind: 'instant_doctor_offer', offer: 'family_care' });
    expect(res.status).toBe(201);
    expect(res.body.pushed).toBe(false);
    expect(res.body.normallyBlockedBy).toEqual(['The Sales switch is off.', 'They have not turned on offers (marketing consent).']);
    const [message] = await messagesIn(res.body.conversationId);
    expect(message).toMatchObject({ kind: 'offer' });
    expect(message!.body).toContain('Family Care covers your household for');
    expect(message!.actions).toEqual([{ type: 'offer', label: 'See Family Care', value: 'family_care' }]);
    expect(pushes).toHaveLength(0);

    // The button works as in real use.
    const tapped = await api()
      .post(v1('/assistant/offers/family_care/respond'))
      .set(auth(user.token))
      .send({ app: 'instant_doctor', event: 'accepted' });
    expect(tapped.body).toEqual({ recorded: 'accepted', route: 'family_care' });

    expect((await sendTest({ email: `${user.id}@test.local`, kind: 'instant_doctor_offer', offer: 'nope' })).status).toBe(404);
  });

  it('Mama Cares offer and check-in', async () => {
    const mother = await createUser();
    const offer = await sendTest({ email: `${mother.id}@test.local`, kind: 'mama_cares_offer' });
    expect(offer.status).toBe(201);
    const [message] = await messagesIn(offer.body.conversationId);
    expect(message!.body).toMatch(/^Automated assistant: Mama Cares Plus\./);
    expect(message!.actions).toEqual([{ type: 'offer', label: 'See Mama Cares Plus', value: 'mama_cares_plus' }]);

    const checkIn = await sendTest({ email: `${mother.id}@test.local`, kind: 'mama_cares_check_in' });
    expect(checkIn.status).toBe(201);
    expect(checkIn.body.pushed).toBe(false); // no Mama Cares push token on this account
    expect(checkIn.body.normallyBlockedBy).toEqual(expect.arrayContaining(['The Outreach switch is off.', 'She joined less than a day ago.']));
  });

  it("needs that app's assistant on", async () => {
    const user = await createUser();
    await setAssistantFlags({ assistant: false });
    const res = await sendTest({ email: `${user.id}@test.local`, kind: 'instant_doctor_greeting' });
    expect(res.status).toBe(409);
    expect(res.body.error?.code ?? res.body.code).toBe('ASSISTANT_OFF');
  });
});
