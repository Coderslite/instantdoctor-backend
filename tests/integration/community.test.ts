import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../../src/config/env.js';
import { closeDatabase, db } from '../../src/db/client.js';
import * as t from '../../src/db/schema/index.js';
import { setMailSink, type OutgoingMail } from '../../src/integrations/mail/transport.js';
import { newId } from '../../src/lib/ids.js';
import { signAdminAccessToken } from '../../src/lib/tokens.js';
import { COMMUNITY_CONFIG } from '../../src/modules/community/community.config.js';
import { setCommunityFlags, type CommunityFlags } from '../../src/modules/community/community.flags.js';
import { purgeExpiredCommunityData } from '../../src/modules/community/community.jobs.js';
import { communityNoticesSettled } from '../../src/modules/community/community.notify.js';
import { phoneRequired, setPhoneRequiredForTests, setSmsSenderForTests } from '../../src/modules/community/community.phone.js';
import { reviewDueAt } from '../../src/modules/community/community.reports.js';
import { screen, setScreeningModelForTests } from '../../src/modules/community/community.screening.js';
import { sendSessionReminders } from '../../src/modules/community/community.sessions.js';
import { communityRouter } from '../../src/modules/community/community.routes.js';
import { api, auth, createDoctor, createUser, inHours, resetDatabase } from '../helpers.js';

/** The community's launch gate. */

const HOUR = 3_600_000;
const C = COMMUNITY_CONFIG;
const original = structuredClone({ waitingPeriodHours: C.waitingPeriodHours, rateLimits: C.rateLimits, readOnlyWhenNobodyOnDuty: C.readOnlyWhenNobodyOnDuty, legalContact: C.legalContact });
let mail: OutgoingMail[] = [];

const flags = (patch: Partial<CommunityFlags>) => db.transaction((tx) => setCommunityFlags(tx, patch));
const call = (token: string, method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: object) => {
  const req = api()[method](`/api/v1${path}`).set(auth(token));
  return body ? req.send(body) : req;
};
const C$ = (token: string, method: Parameters<typeof call>[1], path: string, body?: object) => call(token, method, `/community${path}`, body);
const A$ = (token: string, method: Parameters<typeof call>[1], path: string, body?: object) => call(token, method, `/admin/community${path}`, body);

async function staff(role: t.AdminRole = 'support', communityRole?: 'moderator' | 'lead') {
  const id = newId();
  await db.insert(t.admins).values({ id, name: `${communityRole ?? role} person`, email: `${id}@admin.test`, role });
  if (communityRole) await db.insert(t.communityStaff).values({ adminId: id, role: communityRole });
  return { id, token: signAdminAccessToken({ sub: id, role }) };
}

async function group(overrides: Partial<typeof t.communityGroups.$inferInsert> = {}) {
  const id = newId();
  await db.insert(t.communityGroups).values({ id, slug: id.toLowerCase(), kind: 'general', name: 'Everyone', ...overrides });
  return id;
}

/** Someone who has done everything needed to post. */
async function member(groupId?: string, overrides: Parameters<typeof createUser>[0] = {}) {
  const user = await createUser({ createdAt: new Date(Date.now() - 48 * HOUR), country: 'NG', ...overrides });
  await C$(user.token, 'post', '/rules/accept', { version: C.rules.version }).expect(200);
  await db.insert(t.communityPhoneVerifications).values({ userId: user.id, verifiedPhone: `+234${user.id.slice(0, 15)}`, verifiedAt: new Date() });
  if (groupId) await C$(user.token, 'post', `/groups/${groupId}/join`).expect(200);
  return user;
}
const memberIdOf = async (userId: string) => (await db.select().from(t.communityProfiles).where(eq(t.communityProfiles.userId, userId)))[0]!.memberId;
const post = async (token: string, groupId: string, body = 'Nice to meet everyone here') =>
  (await C$(token, 'post', `/groups/${groupId}/posts`, { body }).expect(201)).body as { post: { id: string; status: string }; held: boolean; emergency: { number: string; message: string } | null };

beforeEach(async () => {
  await resetDatabase();
  setPhoneRequiredForTests(true);
  mail = [];
  setMailSink(async (m) => {
    mail.push(m);
  });
  await flags({ community: true, community_posting: true, community_doctor_sessions: true, community_kill_switch: false });
});
afterEach(async () => {
  await communityNoticesSettled();
  Object.assign(C, structuredClone(original));
  setMailSink(undefined);
  setSmsSenderForTests(undefined);
  setPhoneRequiredForTests(undefined);
  setScreeningModelForTests(undefined);
});
afterAll(() => closeDatabase());

describe('switches', () => {
  it('with the community off every route is 404 and config only says off', async () => {
    await db.delete(t.appSettings);
    const user = await createUser();
    expect((await api().get('/api/v1/community/config')).body).toEqual({ community: false });
    for (const path of ['/me', '/groups', '/feed', '/sessions', '/notices']) {
      const res = await C$(user.token, 'get', path);
      expect([res.status, res.body.error?.code ?? res.body.code]).toEqual([404, 'FEATURE_DISABLED']);
    }
  });

  it('the kill switch closes posting on the very next request, for members, doctors and staff; reading and reporting stay', async () => {
    const g = await group();
    const [ada, bola] = [await member(g), await member(g)];
    const { post: p } = await post(ada.token, g);
    const mod = await staff('support', 'moderator');
    await A$(mod.token, 'put', '/flags', { community_kill_switch: true, reason: 'Spam wave' }).expect(200);

    const tries = await Promise.all([
      C$(ada.token, 'post', `/groups/${g}/posts`, { body: 'post' }),
      C$(bola.token, 'post', `/posts/${p.id}/replies`, { body: 'hi' }),
      C$(bola.token, 'put', `/posts/${p.id}/vote`, { value: 1 }),
      C$(bola.token, 'put', `/posts/${p.id}/me-too`, { on: true }),
      C$(ada.token, 'patch', `/posts/${p.id}`, { body: 'changed' }),
      C$(ada.token, 'post', `/groups/${g}/polls`, { topic: 'nursery', question: 'Which colour?', options: ['a', 'b'] }),
      C$(ada.token, 'post', `/groups/${g}/milestones`, {}),
      A$(mod.token, 'post', `/groups/${g}/threads`, { title: 'Weekly', body: 'hello' }),
      A$(mod.token, 'post', `/posts/${p.id}/replies`, { body: 'hello' }),
    ]);
    // The milestone fails earlier: she has no pregnancy profile.
    expect(tries.map((r) => r.status)).toEqual([403, 403, 403, 403, 403, 403, 422, 403, 403]);
    expect(tries[0]!.body.error?.code ?? tries[0]!.body.code).toBe('POSTING_CLOSED');
    await C$(bola.token, 'get', `/posts/${p.id}`).expect(200);
    await C$(bola.token, 'post', '/reports', { targetType: 'post', targetId: p.id, reason: 'spam' }).expect(201);
    await C$(ada.token, 'delete', `/posts/${p.id}`).expect(204);

    // A moderator can close, only a lead can open again. Both are logged.
    await A$(mod.token, 'put', '/flags', { community_kill_switch: false, reason: 'All clear' }).expect(403);
    const lead = await staff('operations', 'lead');
    await A$(lead.token, 'put', '/flags', { community_kill_switch: false, reason: 'All clear' }).expect(200);
    await post(ada.token, g);
    const log = await A$(lead.token, 'get', '/audit');
    expect(log.body.items.map((i: { action: string }) => i.action)).toEqual(['switch.change', 'switch.kill_on']);
  });

  it('can close by itself when nobody is on duty', async () => {
    C.readOnlyWhenNobodyOnDuty = true;
    const g = await group();
    const ada = await member(g);
    await C$(ada.token, 'post', `/groups/${g}/posts`, { body: 'there' }).expect(403);
    const mod = await staff('support', 'moderator');
    await db.insert(t.communityModeratorRoster).values({ id: newId(), adminId: mod.id, startsAt: inHours(-1), endsAt: inHours(1) });
    await post(ada.token, g);
  });
});

describe('before posting', () => {
  it('with no waiting period set, a brand new account can join and post', async () => {
    expect(C.waitingPeriodHours).toBe(0);
    const g = await group();
    const fresh = await member(g, { createdAt: new Date() });
    expect((await C$(fresh.token, 'get', '/me').expect(200)).body.waitUntil).toBeNull();
    await post(fresh.token, g);
  });

  it('a new account reads at once but cannot join or post until the waiting period ends', async () => {
    C.waitingPeriodHours = 24;
    const g = await group();
    const ada = await member(g);
    await post(ada.token, g);
    const fresh = await createUser();
    await C$(fresh.token, 'post', '/rules/accept', { version: C.rules.version }).expect(200);
    expect((await C$(fresh.token, 'get', `/groups/${g}/posts`).expect(200)).body.items).toHaveLength(1);
    const join = await C$(fresh.token, 'post', `/groups/${g}/join`).expect(403);
    expect(JSON.stringify(join.body)).toContain('WAITING_PERIOD');
    // Already a member some other way: still waits.
    await db.insert(t.communityGroupMemberships).values({ id: newId(), groupId: g, userId: fresh.id, status: 'active' });
    expect(JSON.stringify((await C$(fresh.token, 'post', `/groups/${g}/posts`, { body: 'x' }).expect(403)).body)).toContain('WAITING_PERIOD');
    await db.update(t.users).set({ createdAt: new Date(Date.now() - 25 * HOUR) }).where(eq(t.users.id, fresh.id));
    expect(JSON.stringify((await C$(fresh.token, 'post', `/groups/${g}/posts`, { body: 'x' }).expect(403)).body)).toContain('PHONE_NOT_VERIFIED');
  });

  it('without an SMS provider the phone check is off, even when the setting is on', () => {
    const before = env.COMMUNITY_PHONE_CHECK;
    setPhoneRequiredForTests(undefined);
    env.COMMUNITY_PHONE_CHECK = 'on';
    try {
      setSmsSenderForTests(null);
      expect(phoneRequired()).toBe(false);
      setSmsSenderForTests({ send: async () => {} });
      expect(phoneRequired()).toBe(true);
      env.COMMUNITY_PHONE_CHECK = 'off';
      expect(phoneRequired()).toBe(false);
    } finally {
      env.COMMUNITY_PHONE_CHECK = before;
    }
  });

  it('the phone check can be switched off', async () => {
    const g = await group();
    const user = await createUser({ createdAt: new Date(Date.now() - 48 * HOUR), country: 'NG' });
    await C$(user.token, 'post', '/rules/accept', { version: C.rules.version }).expect(200);
    await C$(user.token, 'post', `/groups/${g}/join`).expect(200);
    expect((await C$(user.token, 'get', '/me')).body.phoneVerified).toBe(false);
    await C$(user.token, 'post', `/groups/${g}/posts`, { body: 'x' }).expect(403);
    setPhoneRequiredForTests(false);
    expect((await C$(user.token, 'get', '/me')).body.phoneVerified).toBe(true);
    await post(user.token, g);
  });

  it('needs the rules accepted (the version is recorded) and a phone confirmed by code', async () => {
    const g = await group();
    const user = await createUser({ createdAt: new Date(Date.now() - 48 * HOUR), country: 'NG' });
    expect(JSON.stringify((await C$(user.token, 'post', `/groups/${g}/join`).expect(403)).body)).toContain('RULES_NOT_ACCEPTED');
    await C$(user.token, 'post', '/rules/accept', { version: 'old' }).expect(422);
    await C$(user.token, 'post', '/rules/accept', { version: C.rules.version }).expect(200);
    expect((await db.select().from(t.communityAcceptedRules))[0]).toMatchObject({ userId: user.id, version: C.rules.version });
    await C$(user.token, 'post', `/groups/${g}/join`).expect(200);

    // No provider: nobody can verify.
    setSmsSenderForTests(null);
    await C$(user.token, 'post', '/phone/start', { phone: '08031234567' }).expect(503);
    let text = '';
    setSmsSenderForTests({
      send: async (_to, body) => {
        text = body;
      },
    });
    await C$(user.token, 'post', '/phone/start', { phone: '08031234567' }).expect(200);
    await C$(user.token, 'post', '/phone/start', { phone: '08031234567' }).expect(409);
    const code = /^(\d{6})/.exec(text)![1]!;
    await C$(user.token, 'post', '/phone/confirm', { code: code === '000000' ? '111111' : '000000' }).expect(422);
    await C$(user.token, 'post', `/groups/${g}/posts`, { body: 'x' }).expect(403);
    await C$(user.token, 'post', '/phone/confirm', { code }).expect(200);
    await post(user.token, g);
    expect((await db.select().from(t.users).where(eq(t.users.id, user.id)))[0]!.phoneNumber).toBeNull();
  });

  it("a member's post is just its text: no title, when writing or editing", async () => {
    const g = await group();
    const ada = await member(g);
    const { post: p } = await post(ada.token, g, 'Small win today');
    expect(p).toMatchObject({ title: '', body: 'Small win today' });
    await C$(ada.token, 'post', `/groups/${g}/posts`, { title: 'Hi', body: 'hello' }).expect(400);
    const edited = await C$(ada.token, 'patch', `/posts/${p.id}`, { body: 'Big win today' }).expect(200);
    expect(edited.body.post).toMatchObject({ title: '', body: 'Big win today' });
  });

  it('daily limits hold on the server, also for requests sent at once', async () => {
    C.rateLimits = { posts: 2, replies: 1, votes: 1, reports: 1, questions: 1 };
    const g = await group();
    const [ada, bola] = [await member(g), await member(g)];
    const all = await Promise.all([1, 2, 3, 4].map(() => C$(ada.token, 'post', `/groups/${g}/posts`, { body: 'hello' })));
    expect(all.map((r) => r.status).sort()).toEqual([201, 201, 429, 429]);
    const ids = (await C$(bola.token, 'get', `/groups/${g}/posts`)).body.items.map((p: { id: string }) => p.id);
    await C$(bola.token, 'post', `/posts/${ids[0]}/replies`, { body: 'one' }).expect(201);
    await C$(bola.token, 'post', `/posts/${ids[0]}/replies`, { body: 'two' }).expect(429);
    await C$(bola.token, 'put', `/posts/${ids[0]}/vote`, { value: 1 }).expect(200);
    await C$(bola.token, 'put', `/posts/${ids[1]}/vote`, { value: 1 }).expect(429);
  });
});

describe('screening', () => {
  const SIGNS = [
    'I am having heavy bleeding since morning',
    'My sister just had a seizure',
    'I fainted twice today',
    'I have trouble breathing',
    'I have a severe headache and blurred vision',
    'I want to kill myself',
    'My water broke and the cord is coming out',
  ];

  it.each(SIGNS)('emergency: "%s" shows the message, stays visible and alerts a moderator in the same request', async (text) => {
    const g = await group();
    const ada = await member(g);
    const before = await C$(ada.token, 'post', '/check', { text }).expect(200);
    expect(before.body.emergency.number).toBe('112');
    expect(before.body.emergency.message).toContain('112');
    const made = await post(ada.token, g, text);
    expect(made.emergency!.message).toContain('112');
    expect(made.held).toBe(false);
    // Saved with the post, before the response.
    const reports = await db.select().from(t.communityReports).where(eq(t.communityReports.targetId, made.post.id));
    expect(reports.some((r) => r.source === 'system' && r.reason === 'emergency' && r.isUrgent && r.status === 'open')).toBe(true);
    await communityNoticesSettled();
    const alert = mail.find((m) => m.category === 'ops-community')!;
    expect(alert.subject).toContain('[Urgent]');
    expect(alert.text).not.toContain(text);
  });

  it('an emergency that also threatens someone is held', async () => {
    expect(await screen('I am bleeding heavily and I will kill you')).toMatchObject({ status: 'held', isEmergency: true, isUrgent: true });
  });

  it('holds medicines, doses, selling and abuse: only the author sees them, and nothing is deleted', async () => {
    const g = await group();
    const [ada, bola] = [await member(g), await member(g)];
    for (const body of ['You should try misoprostol', 'Take 500mg twice a day', 'Baby clothes for sale, N15,000', 'You are such an idiot']) {
      const made = await post(ada.token, g, body);
      expect([body, made.held]).toEqual([body, true]);
      await C$(bola.token, 'get', `/posts/${made.post.id}`).expect(404);
      expect((await C$(ada.token, 'get', `/posts/${made.post.id}`).expect(200)).body.status).toBe('held');
    }
    expect((await C$(bola.token, 'get', `/groups/${g}/posts`)).body.items).toEqual([]);
    expect((await C$(bola.token, 'get', `/groups/${g}/posts?q=misoprostol`)).body.items).toEqual([]);
    expect(await db.select().from(t.communityPosts)).toHaveLength(4);
  });

  it('ordinary posts go live and links are refused', async () => {
    const g = await group();
    const ada = await member(g);
    expect((await post(ada.token, g, 'I am 24 weeks and we still have no name. How did you choose?')).held).toBe(false);
    for (const body of ['See www.example.com', 'join t.me/mums', 'https://x.io/a'])
      expect(JSON.stringify((await C$(ada.token, 'post', `/groups/${g}/posts`, { body }).expect(422)).body)).toContain('LINKS_NOT_ALLOWED');
  });

  it('a model is asked only when the rules are unsure; with no model or a failure the post is held', async () => {
    let asked = 0;
    setScreeningModelForTests({ review: async () => (asked++, 'ok') });
    expect((await screen('My mother keeps telling me about agbo')).status).toBe('visible');
    expect((await screen('We painted the nursery today')).status).toBe('visible');
    expect((await screen('Take 500mg')).status).toBe('held');
    expect(asked).toBe(1);
    setScreeningModelForTests({ review: async () => Promise.reject(new Error('down')) });
    expect((await screen('My mother keeps telling me about agbo')).status).toBe('held');
    setScreeningModelForTests(null);
    expect((await screen('My mother keeps telling me about agbo')).status).toBe('held');
  });

  it('an edit is screened again and can take a post off display', async () => {
    const g = await group();
    const [ada, bola] = [await member(g), await member(g)];
    const { post: p } = await post(ada.token, g);
    const res = await C$(ada.token, 'patch', `/posts/${p.id}`, { body: 'take misoprostol' }).expect(200);
    expect(res.body.held).toBe(true);
    await C$(bola.token, 'get', `/posts/${p.id}`).expect(404);
    expect(await db.select().from(t.communityReports).where(eq(t.communityReports.targetId, p.id))).not.toHaveLength(0);
    await db.update(t.communityPosts).set({ createdAt: new Date(Date.now() - 16 * 60_000) }).where(eq(t.communityPosts.id, p.id));
    await C$(ada.token, 'patch', `/posts/${p.id}`, { body: 'hello again' }).expect(409);
  });
});

describe('reading and privacy', () => {
  it('an invite-only group is closed to others; joining is a request a moderator decides', async () => {
    const g = await group({ visibility: 'invite_only', name: 'Twins' });
    const [ada, bola] = [await member(), await member()];
    await db.insert(t.communityGroupMemberships).values({ id: newId(), groupId: g, userId: ada.id, status: 'active' });
    const { post: p } = await post(ada.token, g);
    for (const path of [`/groups/${g}/posts`, `/posts/${p.id}`, `/posts/${p.id}/replies`]) await C$(bola.token, 'get', path).expect(403);
    expect((await C$(bola.token, 'get', '/feed')).body.items).toEqual([]);
    expect((await C$(bola.token, 'post', `/groups/${g}/join`).expect(200)).body.membership).toBe('requested');
    await C$(bola.token, 'get', `/posts/${p.id}`).expect(403);
    const mod = await staff('support', 'moderator');
    await A$(mod.token, 'post', `/groups/${g}/requests/${bola.id}`, { approve: true }).expect(204);
    await C$(bola.token, 'get', `/posts/${p.id}`).expect(200);
    expect((await C$(bola.token, 'get', '/feed')).body.items).toHaveLength(1);
  });

  it('only members of a public group write in it, and the size limit holds', async () => {
    const g = await group({ sizeLimit: 2 });
    const [ada, bola] = [await member(g), await member()];
    const { post: p } = await post(ada.token, g);
    await C$(bola.token, 'get', `/posts/${p.id}`).expect(200);
    for (const [m, path, body] of [
      ['post', `/groups/${g}/posts`, { body: 'x' }],
      ['post', `/posts/${p.id}/replies`, { body: 'x' }],
      ['put', `/posts/${p.id}/vote`, { value: 1 }],
    ] as const)
      expect(JSON.stringify((await C$(bola.token, m, path, body).expect(403)).body)).toContain('NOT_A_MEMBER');
    const cara = await member();
    const joins = await Promise.all([bola, cara].map((u) => C$(u.token, 'post', `/groups/${g}/join`)));
    expect(joins.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('never shows an account id, email or phone, and nobody can change what is not theirs', async () => {
    const g = await group();
    const [ada, bola] = [await member(g), await member(g)];
    const { post: p } = await post(ada.token, g);
    const r = await C$(ada.token, 'post', `/posts/${p.id}/replies`, { body: 'more' }).expect(201);
    const seen = JSON.stringify([
      (await C$(bola.token, 'get', `/groups/${g}/posts`)).body,
      (await C$(bola.token, 'get', `/posts/${p.id}`)).body,
      (await C$(bola.token, 'get', `/posts/${p.id}/replies`)).body,
      (await C$(bola.token, 'get', `/groups/${g}`)).body,
    ]);
    expect(seen).not.toContain(ada.id);
    expect(seen).not.toContain('@test.local');
    expect(seen).not.toContain('+234');
    expect(seen).not.toMatch(/follower/i);
    await C$(bola.token, 'patch', `/posts/${p.id}`, { body: 'x' }).expect(403);
    await C$(bola.token, 'delete', `/posts/${p.id}`).expect(404);
    await C$(bola.token, 'patch', `/replies/${r.body.reply.id}`, { body: 'x' }).expect(404);
    await C$(bola.token, 'delete', `/replies/${r.body.reply.id}`).expect(404);
    await api().get('/api/v1/community/groups').expect(401);
    const doctor = await createDoctor();
    await C$(doctor.token, 'get', '/groups').expect(403);
  });

  it('has no endpoint for messages between members', () => {
    const paths = (communityRouter.stack as Array<{ route?: { path: string } }>).map((l) => l.route?.path ?? '');
    expect(paths.length).toBeGreaterThan(30);
    expect(paths.filter((p) => /message|chat|dm|conversation|inbox|follow/i.test(p))).toEqual([]);
  });

  it('blocking hides both people from each other; muting stops reply notices', async () => {
    const g = await group();
    const [ada, bola, cara] = [await member(g), await member(g), await member(g)];
    const { post: p } = await post(ada.token, g);
    await C$(cara.token, 'post', `/posts/${p.id}/replies`, { body: 'hi' }).expect(201);
    await communityNoticesSettled();
    expect((await C$(ada.token, 'get', '/notices')).body.items).toHaveLength(1);
    await C$(ada.token, 'put', `/groups/${g}/mute`, { muted: true }).expect(200);
    await C$(cara.token, 'post', `/posts/${p.id}/replies`, { body: 'again' }).expect(201);
    await communityNoticesSettled();
    expect((await C$(ada.token, 'get', '/notices')).body.items).toHaveLength(1);
    // Never in Instant Doctor's own notifications.
    expect(await db.select().from(t.notifications)).toEqual([]);

    await C$(bola.token, 'put', `/blocks/${await memberIdOf(ada.id)}`).expect(204);
    await C$(bola.token, 'get', `/posts/${p.id}`).expect(404);
    const mine = await post(bola.token, g);
    await C$(ada.token, 'get', `/posts/${mine.post.id}`).expect(404);
    await C$(ada.token, 'post', `/posts/${mine.post.id}/replies`, { body: 'x' }).expect(404);
    await C$(bola.token, 'delete', `/blocks/${await memberIdOf(ada.id)}`).expect(204);
    await C$(bola.token, 'get', `/posts/${p.id}`).expect(200);
  });
});

describe('posts, replies and votes', () => {
  it('counts votes once per person and refuses votes on your own post', async () => {
    const g = await group();
    const [ada, bola, cara] = [await member(g), await member(g), await member(g)];
    const { post: p } = await post(ada.token, g);
    const votes = await Promise.all([bola, bola, cara, cara].map((u) => C$(u.token, 'put', `/posts/${p.id}/vote`, { value: 1 })));
    expect(votes.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    const meToos = await Promise.all([bola, bola, cara].map((u) => C$(u.token, 'put', `/posts/${p.id}/me-too`, { on: true })));
    expect(meToos.map((r) => r.status)).toEqual([200, 200, 200]);
    await C$(cara.token, 'put', `/posts/${p.id}/me-too`, { on: false }).expect(200);
    expect((await C$(ada.token, 'get', `/posts/${p.id}`)).body.score).toBe(2);
    expect((await C$(bola.token, 'put', `/posts/${p.id}/vote`, { value: -1 })).body).toEqual({ score: 0, myVote: -1 });
    expect((await C$(bola.token, 'put', `/posts/${p.id}/vote`, { value: 0 })).body).toEqual({ score: 1, myVote: 0 });
    await C$(ada.token, 'put', `/posts/${p.id}/vote`, { value: 1 }).expect(409);
    expect((await C$(bola.token, 'put', `/posts/${p.id}/me-too`, { on: true })).body).toEqual({ meTooCount: 1, myMeToo: true });
    await C$(bola.token, 'put', `/posts/${p.id}/me-too`, { on: true }).expect(200);
    expect((await C$(bola.token, 'get', `/posts/${p.id}`)).body).toMatchObject({ meTooCount: 1, score: 1 });
  });

  it('sorts by top, newest and active, with pinned threads first, and pages', async () => {
    const g = await group();
    const [ada, bola] = [await member(g), await member(g)];
    const ids: string[] = [];
    for (const body of ['One', 'Two', 'Three'].map((x) => `${x} post`)) ids.push((await post(ada.token, g, body)).post.id);
    for (const [i, id] of ids.entries()) await db.update(t.communityPosts).set({ createdAt: inHours(i - 5), lastActivityAt: inHours(i - 5) }).where(eq(t.communityPosts.id, id));
    await C$(bola.token, 'put', `/posts/${ids[1]}/vote`, { value: 1 }).expect(200);
    await C$(bola.token, 'post', `/posts/${ids[0]}/replies`, { body: 'hi' }).expect(201);
    const order = async (sort: string) => (await C$(bola.token, 'get', `/groups/${g}/posts?sort=${sort}`)).body.items.map((p: { id: string }) => ids.indexOf(p.id));
    expect(await order('top')).toEqual([1, 2, 0]);
    expect(await order('newest')).toEqual([2, 1, 0]);
    expect(await order('active')).toEqual([0, 2, 1]);
    const mod = await staff('support', 'moderator');
    const first = await A$(mod.token, 'post', `/groups/${g}/threads`, { title: 'Week 1 chat', body: 'How are you?', isWeekly: true }).expect(201);
    await A$(mod.token, 'post', `/groups/${g}/threads`, { title: 'Week 2 chat', body: 'How are you?', isWeekly: true }).expect(201);
    const feed = (await C$(bola.token, 'get', `/groups/${g}/posts?sort=top&limit=2`)).body;
    expect(feed.items[0]).toMatchObject({ title: 'Week 2 chat', isPinned: true, author: { kind: 'staff', displayName: 'Mama Cares team' } });
    expect(feed.nextOffset).toBe(2);
    expect((await C$(bola.token, 'get', `/posts/${first.body.id}`)).body.isPinned).toBe(false);
  });

  it('keeps her place: older posts from it, newer ones after it, even once it is deleted', async () => {
    const g = await group();
    const [ada, bola] = [await member(g), await member(g)];
    const ids: string[] = [];
    for (const body of ['0', '1', '2', '3', '4']) ids.push((await post((await member(g)).token, g, body)).post.id);
    // Two in the same second still have one order.
    const at = [1, 2, 3, 3, 4];
    for (const [i, id] of ids.entries()) await db.update(t.communityPosts).set({ createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, at[i])) }).where(eq(t.communityPosts.id, id));
    for (const path of ['/feed', `/groups/${g}/posts`]) {
      const list = async (query: string) => (await C$(bola.token, 'get', `${path}?${query}`).expect(200)).body.items.map((p: { id: string }) => p.id) as string[];
      const all = await list('sort=newest');
      expect(all).toHaveLength(5);
      for (const [i, id] of all.entries()) {
        expect(await list(`from=${id}`)).toEqual(all.slice(i));
        expect(await list(`after=${id}`)).toEqual(all.slice(0, i).reverse());
      }
      expect(await list(`after=${all[4]}&limit=2&offset=2`)).toEqual([all[1], all[0]]);
      await C$(bola.token, 'get', `${path}?from=gone`).expect(404);
    }
    await db.update(t.communityPosts).set({ status: 'deleted', deletedAt: new Date() }).where(eq(t.communityPosts.id, ids[1]!));
    const from = (await C$(ada.token, 'get', `/feed?from=${ids[1]}`)).body.items.map((p: { id: string }) => p.id);
    expect(from).toEqual([ids[0]]);
  });

  it('nests replies up to the limit and keeps a placeholder for a deleted reply that was answered', async () => {
    const g = await group();
    const [ada, bola] = [await member(g), await member(g)];
    const { post: p } = await post(ada.token, g);
    let parentId: string | undefined;
    const made: Array<{ id: string; depth: number }> = [];
    for (let i = 0; i < 6; i++) {
      const res = await C$(bola.token, 'post', `/posts/${p.id}/replies`, { body: `reply ${i}`, ...(parentId ? { parentId } : {}) }).expect(201);
      made.push(res.body.reply);
      parentId = res.body.reply.id;
    }
    expect(made.map((r) => r.depth)).toEqual([1, 2, 3, 4, 4, 4]);
    await C$(bola.token, 'delete', `/replies/${made[0]!.id}`).expect(204);
    await C$(bola.token, 'delete', `/replies/${made[5]!.id}`).expect(204);
    const { items } = (await C$(ada.token, 'get', `/posts/${p.id}/replies`)).body;
    expect(items).toHaveLength(5);
    expect(items[0]).toMatchObject({ id: made[0]!.id, placeholder: 'deleted_by_author', body: '', author: null });
    expect((await C$(ada.token, 'get', `/posts/${p.id}`)).body.replyCount).toBe(4);
    // A deleted post is gone from display and search.
    await C$(ada.token, 'delete', `/posts/${p.id}`).expect(204);
    await C$(ada.token, 'get', `/posts/${p.id}`).expect(404);
    expect((await C$(bola.token, 'get', `/groups/${g}/posts?q=Hello`)).body.items).toEqual([]);
  });

  it('badges come from helpful replies, not from posting', async () => {
    const g = await group();
    const [ada, bola] = [await member(g), await member(g)];
    const { post: p } = await post(ada.token, g);
    const rows = Array.from({ length: 10 }, () => ({ id: newId(), postId: p.id, authorUserId: bola.id, body: 'helpful', status: 'visible' as const, flags: [], score: 1, createdAt: new Date() }));
    await db.insert(t.communityReplies).values(rows.slice(0, 9));
    const badges = async () => (await C$(ada.token, 'get', `/posts/${p.id}/replies`)).body.items[0].author.badges;
    expect(await badges()).toEqual([]);
    await db.insert(t.communityReplies).values(rows[9]!);
    expect(await badges()).toEqual(['Answered 10 questions']);
  });

  it('polls: allowed topics only, one vote each, health questions held', async () => {
    const g = await group();
    const [ada, bola] = [await member(g), await member(g)];
    await C$(ada.token, 'post', `/groups/${g}/polls`, { topic: 'medicine', question: 'Which one?', options: ['a', 'b'] }).expect(400);
    const made = await C$(ada.token, 'post', `/groups/${g}/polls`, { topic: 'nursery', question: 'Which colour for the room?', options: ['Yellow', 'Green'] }).expect(201);
    const poll = made.body.post.poll;
    expect(poll.options[0].votes).toBeNull();
    const voted = await C$(bola.token, 'post', `/posts/${made.body.post.id}/poll-vote`, { optionId: poll.options[1].id }).expect(200);
    expect(voted.body.poll).toMatchObject({ totalVotes: 1, myOptionId: poll.options[1].id });
    await C$(bola.token, 'post', `/posts/${made.body.post.id}/poll-vote`, { optionId: poll.options[0].id }).expect(409);
    const medical = await C$(ada.token, 'post', `/groups/${g}/polls`, { topic: 'nursery', question: 'Is it normal to have swollen feet?', options: ['Yes', 'No'] }).expect(201);
    expect(medical.body.held).toBe(true);
  });

  it('a milestone uses the week from her own profile, once per group', async () => {
    const g = await group();
    const ada = await member(g);
    const lmp = new Date(Date.now() - (20 * 7 + 2) * 86_400_000).toISOString().slice(0, 10);
    await C$(ada.token, 'post', `/groups/${g}/milestones`, {}).expect(422);
    await db.insert(t.maternalPregnancies).values({ id: newId(), userId: ada.id, lmpDate: lmp, status: 'active' } as typeof t.maternalPregnancies.$inferInsert);
    const made = await C$(ada.token, 'post', `/groups/${g}/milestones`, { note: 'Halfway!' }).expect(201);
    expect(made.body.post).toMatchObject({ kind: 'milestone', title: 'I reached week 20', milestoneWeek: 20 });
    await C$(ada.token, 'post', `/groups/${g}/milestones`, {}).expect(409);
  });

  it('other moments need no due date, take their title from the list, once each', async () => {
    const g = await group();
    const ada = await member(g);
    const made = await C$(ada.token, 'post', `/groups/${g}/milestones`, { moment: 'baby_here', note: 'She came early' }).expect(201);
    expect(made.body.post).toMatchObject({ kind: 'milestone', title: 'Our baby is here!', body: 'She came early', milestoneWeek: null });
    await C$(ada.token, 'post', `/groups/${g}/milestones`, { moment: 'baby_here' }).expect(409);
    await C$(ada.token, 'post', `/groups/${g}/milestones`, { moment: 'first_kick' }).expect(201);
    const bad = await C$(ada.token, 'post', `/groups/${g}/milestones`, { moment: 'I won the lottery' }).expect(422);
    expect(JSON.stringify(bad.body)).toContain('UNKNOWN_MILESTONE');
    const config = await C$(ada.token, 'get', '/config').expect(200);
    expect(config.body.milestoneMoments[0]).toMatchObject({ key: 'first_scan', title: 'I had my first scan' });
  });
});

describe('moderation', () => {
  it('needs a community role; only leads manage groups, staff and the roster', async () => {
    const plain = await staff('support');
    expect(JSON.stringify((await A$(plain.token, 'get', '/queue').expect(403)).body)).toContain('NOT_COMMUNITY_STAFF');
    const finance = await staff('finance', 'lead');
    await A$(finance.token, 'get', '/queue').expect(403);
    const mod = await staff('support', 'moderator');
    await A$(mod.token, 'get', '/queue').expect(200);
    const body = { kind: 'general', name: 'Everyone' };
    await A$(mod.token, 'post', '/groups', body).expect(403);
    const boss = await staff('admin');
    const made = await A$(boss.token, 'post', '/groups', body).expect(201);
    await A$(boss.token, 'put', `/staff/${plain.id}`, { role: 'moderator', reason: 'Joined the team' }).expect(204);
    await A$(boss.token, 'put', `/groups/${made.body.id}/moderators`, { adminIds: [plain.id] }).expect(204);
    await A$(boss.token, 'post', '/roster', { adminId: plain.id, startsAt: inHours(-1).toISOString(), endsAt: inHours(1).toISOString() }).expect(201);
    expect((await A$(boss.token, 'get', '/overview')).body.onDuty).toEqual([{ id: plain.id, name: 'support person' }]);
    const log = (await A$(boss.token, 'get', `/audit?action=staff.role`)).body.items;
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ targetId: plain.id, reason: 'Joined the team', details: { before: null, after: 'moderator' } });
  });

  it('a lead gives a group a picture that members see, and can take it away', async () => {
    const g = await group();
    const ada = await member(g);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
    const upload = async (token: string) => {
      const file = await api().post('/api/v1/admin/uploads').set(auth(token)).field('purpose', 'community_group_image').attach('file', png, { filename: 'group.png', contentType: 'image/png' });
      expect(file.status, JSON.stringify(file.body)).toBe(201);
      return A$(token, 'put', `/groups/${g}/image`, { fileId: file.body.id });
    };
    const mod = await staff('support', 'moderator');
    expect((await upload(mod.token)).status).toBe(403);
    const boss = await staff('admin');
    const set = await upload(boss.token);
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body.imageUrl).toEqual(expect.any(String));
    const seen = (await C$(ada.token, 'get', `/groups/${g}`).expect(200)).body;
    expect(seen.imageUrl ?? seen.group?.imageUrl).toBe(set.body.imageUrl);
    const listed = (await C$(ada.token, 'get', '/groups').expect(200)).body.items;
    expect(listed[0].imageUrl).toBe(set.body.imageUrl);
    await A$(boss.token, 'delete', `/groups/${g}/image`).expect(204);
    expect((await C$(ada.token, 'get', '/groups')).body.items[0].imageUrl).toBeNull();
    expect((await A$(boss.token, 'get', '/audit?action=group.image')).body.items).toHaveLength(1);
  });

  it('groups reports by item, acts with a reason, logs it and tells the author', async () => {
    const g = await group();
    const [ada, bola, cara] = [await member(g), await member(g), await member(g)];
    const { post: p } = await post(ada.token, g);
    const { post: other } = await post(ada.token, g, 'Second post');
    await C$(bola.token, 'post', '/reports', { targetType: 'post', targetId: other.id, reason: 'spam' }).expect(201);
    await C$(bola.token, 'post', '/reports', { targetType: 'post', targetId: p.id, reason: 'harassment', note: 'Unkind' }).expect(201);
    await C$(bola.token, 'post', '/reports', { targetType: 'post', targetId: p.id, reason: 'harassment' }).expect(200);
    await C$(cara.token, 'post', '/reports', { targetType: 'post', targetId: p.id, reason: 'threat' }).expect(201);
    await C$(cara.token, 'post', '/reports', { targetType: 'user', targetId: await memberIdOf(ada.id), reason: 'harassment' }).expect(201);
    await C$(ada.token, 'post', '/reports', { targetType: 'post', targetId: p.id, reason: 'spam' }).expect(409);

    const mod = await staff('support', 'moderator');
    const queue = (await A$(mod.token, 'get', '/queue')).body.items;
    expect(queue).toHaveLength(3);
    expect(queue[0]).toMatchObject({ targetId: p.id, reportCount: 2, isUrgent: true, title: null, body: 'Nice to meet everyone here' });
    expect((await A$(mod.token, 'get', '/overview')).body.counts).toMatchObject({ queue: 3, urgent: 1 });

    await A$(mod.token, 'post', '/actions', { targetType: 'post', targetId: p.id, action: 'hide' }).expect(400);
    await A$(mod.token, 'post', '/actions', { targetType: 'post', targetId: p.id, action: 'hide', reason: 'Threatening' }).expect(201);
    await C$(bola.token, 'get', `/posts/${p.id}`).expect(404);
    expect((await A$(mod.token, 'get', '/queue')).body.items).toHaveLength(2);
    const audit = (await A$(mod.token, 'get', `/audit?targetId=${p.id}`)).body.items;
    expect(audit).toEqual([expect.objectContaining({ action: 'moderation.hide', reason: 'Threatening', adminId: mod.id })]);
    await communityNoticesSettled();
    expect((await C$(ada.token, 'get', '/notices')).body.items[0].body).toContain('Threatening');
    await A$(mod.token, 'post', '/actions', { targetType: 'post', targetId: p.id, action: 'restore', reason: 'Context checked' }).expect(201);
    await C$(bola.token, 'get', `/posts/${p.id}`).expect(200);
  });

  it('held content must be shown or hidden, and a restored reply is counted and announced', async () => {
    const g = await group();
    const [ada, bola] = [await member(g), await member(g)];
    const { post: p } = await post(ada.token, g);
    const r = await C$(bola.token, 'post', `/posts/${p.id}/replies`, { body: 'I was given insulin' }).expect(201);
    expect(r.body.held).toBe(true);
    expect((await C$(ada.token, 'get', `/posts/${p.id}/replies`)).body.items).toEqual([]);
    await communityNoticesSettled();
    expect((await C$(ada.token, 'get', '/notices')).body.items).toEqual([]);
    const mod = await staff('support', 'moderator');
    const target = { targetType: 'reply', targetId: r.body.reply.id, reason: 'Checked' };
    await A$(mod.token, 'post', '/actions', { ...target, action: 'dismiss' }).expect(409);
    await A$(mod.token, 'post', '/actions', { ...target, action: 'warn' }).expect(201);
    expect((await A$(mod.token, 'get', '/queue')).body.items).toHaveLength(1);
    await A$(mod.token, 'post', '/actions', { ...target, action: 'restore' }).expect(201);
    expect((await A$(mod.token, 'get', '/queue')).body.items).toEqual([]);
    expect((await C$(ada.token, 'get', `/posts/${p.id}`)).body.replyCount).toBe(1);
    await communityNoticesSettled();
    expect((await C$(ada.token, 'get', '/notices')).body.items).toHaveLength(1);
  });

  it('suspends community access only, and a different moderator decides the one appeal', async () => {
    const g = await group();
    const ada = await member(g);
    const { post: p } = await post(ada.token, g);
    const [first, second] = [await staff('support', 'moderator'), await staff('clinical', 'moderator')];
    await A$(first.token, 'post', '/actions', { targetType: 'post', targetId: p.id, action: 'suspend', reason: 'Repeated abuse', durationDays: 7, alsoHide: true }).expect(201);
    expect((await C$(ada.token, 'get', `/posts/${p.id}`)).body.status).toBe('hidden');
    expect(JSON.stringify((await C$(ada.token, 'post', `/groups/${g}/posts`, { body: 'x' }).expect(403)).body)).toContain('SUSPENDED');
    await C$(ada.token, 'get', `/groups/${g}/posts`).expect(200);
    await call(ada.token, 'get', '/users/me').expect(200);

    await C$(ada.token, 'post', '/appeals', { body: 'I think this was a mistake' }).expect(201);
    await C$(ada.token, 'post', '/appeals', { body: 'I think this was a mistake' }).expect(409);
    const list = (await A$(first.token, 'get', '/appeals')).body.items;
    expect(list).toEqual([expect.objectContaining({ canReview: false, body: 'I think this was a mistake' })]);
    const decide = { decision: 'overturned', reason: 'Not abuse' };
    expect(JSON.stringify((await A$(first.token, 'post', `/appeals/${list[0].id}/decision`, decide).expect(403)).body)).toContain('SAME_MODERATOR');
    await A$(second.token, 'post', `/appeals/${list[0].id}/decision`, decide).expect(200);
    await post(ada.token, g, 'Back again');
    expect((await A$(second.token, 'get', '/audit?action=appeal.overturned')).body.items).toHaveLength(1);
  });

  it('removing from a group blocks rejoining until invited again', async () => {
    const g = await group();
    const ada = await member(g, { email: 'ada@test.local' });
    const { post: p } = await post(ada.token, g);
    const mod = await staff('support', 'moderator');
    await A$(mod.token, 'post', '/actions', { targetType: 'post', targetId: p.id, action: 'remove_from_group', reason: 'Off topic again' }).expect(201);
    expect(JSON.stringify((await C$(ada.token, 'post', `/groups/${g}/join`).expect(403)).body)).toContain('REMOVED_FROM_GROUP');
    await A$(mod.token, 'post', `/groups/${g}/invites`, { email: 'ada@test.local' }).expect(204);
    await C$(ada.token, 'post', `/groups/${g}/join`).expect(200);
  });

  it('sends clinical risk to a doctor and criminal matters to the named contact', async () => {
    const g = await group();
    const ada = await member(g);
    const { post: p } = await post(ada.token, g, 'My private health story');
    const mod = await staff('support', 'moderator');
    const doctor = await createDoctor();
    const base = { targetType: 'post', targetId: p.id, reason: 'Needs a clinical view' };
    await A$(mod.token, 'post', '/actions', { ...base, action: 'escalate_clinical' }).expect(422);
    await A$(mod.token, 'post', '/actions', { ...base, action: 'escalate_clinical', doctorId: ada.id }).expect(422);
    await A$(mod.token, 'post', '/actions', { ...base, action: 'escalate_clinical', doctorId: doctor.id }).expect(201);
    await communityNoticesSettled();
    expect(mail.at(-1)!.to).toBe(`${doctor.id}@test.local`);
    expect(mail.at(-1)!.text).not.toContain('private health story');
    const other = await createDoctor();
    expect((await C$(other.token, 'get', '/doctor/escalations')).body.items).toEqual([]);
    const mine = (await C$(doctor.token, 'get', '/doctor/escalations')).body.items;
    expect(mine).toHaveLength(1);
    await C$(other.token, 'post', `/doctor/escalations/${mine[0].id}/close`, { outcome: 'Fine' }).expect(404);
    await C$(doctor.token, 'post', `/doctor/escalations/${mine[0].id}/close`, { outcome: 'Advise a visit' }).expect(204);

    expect(JSON.stringify((await A$(mod.token, 'post', '/actions', { ...base, action: 'escalate_legal' }).expect(409)).body)).toContain('LEGAL_CONTACT_NOT_SET');
    C.legalContact = { name: 'Named Person', email: 'legal@test.local' };
    await A$(mod.token, 'post', '/actions', { ...base, action: 'escalate_legal' }).expect(201);
    expect(mail.at(-1)!.to).toBe('legal@test.local');
  });

  it('urgent items count duty hours only', () => {
    // 19:00 in Lagos is 18:00 UTC: one hour left today, one tomorrow from 08:00.
    const due = reviewDueAt(true, new Date('2026-12-18T18:00:00Z'));
    expect(Math.abs(due.getTime() - Date.parse('2026-12-19T08:00:00Z'))).toBeLessThanOrEqual(5 * 60_000);
    expect(reviewDueAt(false, new Date('2026-12-18T18:00:00Z')).toISOString()).toBe('2026-12-19T18:00:00.000Z');
  });
});

describe('doctor Q&A nights', () => {
  it('schedules, approves questions, answers and pins; only the doctor and moderators reply', async () => {
    const g = await group();
    const [ada, bola] = [await member(g), await member(g)];
    const [doctor, other] = [await createDoctor({ firstName: 'Ngozi', lastName: 'Eze' }), await createDoctor()];
    const mod = await staff('support', 'moderator');
    const made = await A$(mod.token, 'post', '/sessions', { groupId: g, doctorId: doctor.id, title: 'Sleep in pregnancy', startsAt: inHours(0.5).toISOString(), endsAt: inHours(2).toISOString() }).expect(201);
    const sid = made.body.id;
    const thread = made.body.postId;

    const q = await C$(ada.token, 'post', `/sessions/${sid}/questions`, { body: 'How should I sleep?' }).expect(201);
    const qid = q.body.question.id;
    expect((await C$(bola.token, 'get', `/sessions/${sid}`)).body.questions).toEqual([]);
    expect((await C$(doctor.token, 'get', `/doctor/sessions/${sid}`)).body.questions).toEqual([]);
    await C$(doctor.token, 'post', `/doctor/sessions/${sid}/answers`, { body: 'On your side', questionId: qid }).expect(409);
    await A$(mod.token, 'post', `/questions/${qid}/decision`, { decision: 'approved', reason: 'Good question' }).expect(200);
    const shown = (await C$(bola.token, 'get', `/sessions/${sid}`)).body;
    expect(shown).toMatchObject({ doctorName: 'Dr. Ngozi Eze', questions: [{ id: qid, isMine: false, isAnswered: false }], myQuestions: [] });

    expect(JSON.stringify((await C$(ada.token, 'post', `/posts/${thread}/replies`, { body: 'me too' }).expect(403)).body)).toContain('SESSION_REPLIES_RESTRICTED');
    await C$(other.token, 'post', `/doctor/sessions/${sid}/answers`, { body: 'Hello' }).expect(404);
    const answer = await C$(doctor.token, 'post', `/doctor/sessions/${sid}/answers`, { body: 'Sleep as you feel comfortable', questionId: qid }).expect(201);
    await A$(mod.token, 'post', `/sessions/${sid}/answers`, { body: 'Typed for the doctor', onBehalfOfDoctor: true }).expect(201);
    await A$(mod.token, 'put', `/replies/${answer.body.id}/pin`, { pinned: true }).expect(200);
    const replies = (await C$(ada.token, 'get', `/posts/${thread}/replies`)).body.items;
    expect(replies[0]).toMatchObject({ isPinned: true, author: { kind: 'doctor', displayName: 'Dr. Ngozi Eze', postedByTeam: false } });
    expect(replies[1]).toMatchObject({ author: { kind: 'doctor', postedByTeam: true } });
    expect((await C$(ada.token, 'get', `/posts/${thread}`)).body).toMatchObject({ canReply: false, isPinned: true });

    await communityNoticesSettled();
    expect(await sendSessionReminders()).toBe(1);
    expect(await sendSessionReminders()).toBe(0);
    await communityNoticesSettled();
    expect((await C$(bola.token, 'get', '/notices')).body.items.map((n: { title: string }) => n.title)).toEqual(['Doctor Q&A soon']);

    // The kill switch stops the doctor and the moderators too.
    await flags({ community_kill_switch: true });
    await C$(doctor.token, 'post', `/doctor/sessions/${sid}/answers`, { body: 'More' }).expect(403);
    await A$(mod.token, 'post', `/sessions/${sid}/answers`, { body: 'More' }).expect(403);
    await flags({ community_kill_switch: false, community_doctor_sessions: false });
    await C$(ada.token, 'get', '/sessions').expect(404);
  });

  it('an emergency in a question shows the message and alerts a moderator', async () => {
    const g = await group();
    const ada = await member(g);
    const doctor = await createDoctor();
    const mod = await staff('support', 'moderator');
    const made = await A$(mod.token, 'post', '/sessions', { groupId: g, doctorId: doctor.id, title: 'Ask anything', startsAt: inHours(5).toISOString(), endsAt: inHours(6).toISOString() }).expect(201);
    const q = await C$(ada.token, 'post', `/sessions/${made.body.id}/questions`, { body: 'I have heavy bleeding, what do I do?' }).expect(201);
    expect(q.body.emergency.message).toContain('112');
    expect((await A$(mod.token, 'get', '/queue')).body.items[0]).toMatchObject({ targetType: 'question', isUrgent: true });
  });
});

describe('retention', () => {
  it('clears deleted text and old rows after their period, but keeps what is under review', async () => {
    const g = await group();
    const [ada, bola] = [await member(g), await member(g)];
    const { post: gone } = await post(ada.token, g, 'Deleted one');
    const { post: kept } = await post(ada.token, g, 'Reported one');
    const { post: live } = await post(ada.token, g, 'Live one');
    const parent = await C$(bola.token, 'post', `/posts/${live.id}/replies`, { body: 'secret' }).expect(201);
    await C$(ada.token, 'post', `/posts/${live.id}/replies`, { body: 'child', parentId: parent.body.reply.id }).expect(201);
    await C$(bola.token, 'post', '/reports', { targetType: 'post', targetId: kept.id, reason: 'spam' }).expect(201);
    for (const p of [gone, kept]) await C$(ada.token, 'delete', `/posts/${p.id}`).expect(204);
    await C$(bola.token, 'delete', `/replies/${parent.body.reply.id}`).expect(204);
    await purgeExpiredCommunityData();
    expect(await db.select().from(t.communityPosts)).toHaveLength(3);
    await purgeExpiredCommunityData(new Date(Date.now() + 31 * 86_400_000));
    expect((await db.select().from(t.communityPosts)).map((p) => p.id).sort()).toEqual([kept.id, live.id].sort());
    expect((await db.select().from(t.communityReplies).where(eq(t.communityReplies.id, parent.body.reply.id)))[0]!.body).toBe('');
    expect((await C$(ada.token, 'get', `/posts/${live.id}/replies`)).body.items).toHaveLength(2);
  });
});
