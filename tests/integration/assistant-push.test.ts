import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.ASSISTANT_ENABLED = 'true';
  process.env.ASSISTANT_TEST_TOOLS = 'true';
});

const pushes = vi.hoisted(() => [] as Array<{ tokens: unknown[]; message: { title: string; body: string; data?: Record<string, string> } }>);
vi.mock('../../src/integrations/push.js', () => ({
  sendPush: vi.fn(async (tokens: unknown[], message: { title: string; body: string; data?: Record<string, string> }) => {
    pushes.push({ tokens, message });
  }),
}));

import { closeDatabase, db } from '../../src/db/client.js';
import * as s from '../../src/db/schema/index.js';
import { newId } from '../../src/lib/ids.js';
import { setAssistantFlags } from '../../src/modules/assistant/assistant.flags.js';
import { pushPreview } from '../../src/modules/assistant/assistant.push.js';
import { adminToken, api, auth, createUser, resetDatabase } from '../helpers.js';

/** Pushes for assistant messages: the team's replies and check-ins, to the right app's token. */

afterAll(() => closeDatabase());
const v1 = (path: string) => `/api/v1${path}`;
const MAMA_TOKEN = 'mama-cares-device-token-0123456789';

beforeEach(async () => {
  await resetDatabase();
  pushes.length = 0;
  await setAssistantFlags({ assistant: true, outreach: true, sales: false, mama_cares_assistant: true });
});

describe('assistant push notifications', () => {
  it('Mama Cares keeps its own token and never touches users.fcm_token', async () => {
    const mother = await createUser({ fcmToken: 'instant-doctor-token' });
    const res = await api().put(v1('/assistant/push-token')).set(auth(mother.token)).send({ app: 'mama_cares', token: MAMA_TOKEN, platform: 'ios' });
    expect(res.status).toBe(200);
    const [user] = await db.select({ fcmToken: s.users.fcmToken }).from(s.users).where(eq(s.users.id, mother.id));
    expect(user!.fcmToken).toBe('instant-doctor-token');

    // The same phone signs in as someone else: the token moves with it.
    const other = await createUser();
    await api().put(v1('/assistant/push-token')).set(auth(other.token)).send({ app: 'mama_cares', token: MAMA_TOKEN, platform: 'ios' });
    const rows = await db.select().from(s.appPushTokens);
    expect(rows).toEqual([expect.objectContaining({ userId: other.id, app: 'mama_cares' })]);

    // Sign-out removes it.
    await api().delete(v1('/assistant/push-token')).set(auth(other.token)).send({ token: MAMA_TOKEN });
    expect(await db.select().from(s.appPushTokens)).toHaveLength(0);
  });

  it('the check-in reaches her Mama Cares phone, not the Instant Doctor token', async () => {
    const admin = await adminToken('support');
    const mother = await createUser({ fcmToken: 'instant-doctor-token' });
    await api().put(v1('/assistant/push-token')).set(auth(mother.token)).send({ app: 'mama_cares', token: MAMA_TOKEN, platform: 'android' });
    const sent = await api().post(v1('/admin/assistant/test/check-in')).set(auth(admin)).send({ email: `${mother.id}@test.local` });
    expect(sent.status).toBe(201);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]!.tokens).toEqual([MAMA_TOKEN]);
    expect(pushes[0]!.message.title).toBe('Mama Cares assistant (automated)');
    expect(pushes[0]!.message.body).toMatch(/^Hi, I'm the Mama Cares assistant/);
    expect(pushes[0]!.message.data).toMatchObject({ type: 'assistant', app: 'mama_cares', conversationId: sent.body.conversationId });
  });

  it('a reply from the team pushes to the app the chat is in', async () => {
    const admin = await adminToken('support');
    const mother = await createUser({ fcmToken: 'instant-doctor-token' });
    await api().put(v1('/assistant/push-token')).set(auth(mother.token)).send({ app: 'mama_cares', token: MAMA_TOKEN, platform: 'ios' });
    const mamaChat = newId();
    const doctorChat = newId();
    await db.insert(s.assistantConversations).values([
      { id: mamaChat, userId: mother.id, app: 'mama_cares' },
      { id: doctorChat, userId: mother.id, app: 'instant_doctor' },
    ]);

    await api().post(v1(`/admin/assistant/conversations/${mamaChat}/messages`)).set(auth(admin)).send({ body: 'Hi, this is Ada from the team. The kick counter is on the Health tab.' });
    await api().post(v1(`/admin/assistant/conversations/${doctorChat}/messages`)).set(auth(admin)).send({ body: 'Hello from support.' });

    expect(pushes.map((p) => [p.tokens, p.message.title])).toEqual([
      [[MAMA_TOKEN], 'Mama Cares team'],
      [['instant-doctor-token'], 'Instant Doctor team'],
    ]);
    expect(pushes[0]!.message.body).toBe('Hi, this is Ada from the team. The kick counter is on the Health tab.');
  });

  it('no token, no push; answers to her own questions never push', async () => {
    const mother = await createUser();
    await api().post(v1('/assistant/messages')).set(auth(mother.token)).send({ app: 'mama_cares', text: 'Where is the kick counter?' });
    expect(pushes).toHaveLength(0);
  });

  it('keeps the preview short and drops the automated label', () => {
    expect(pushPreview('Automated assistant: Hi there.')).toBe('Hi there.');
    expect(pushPreview('x'.repeat(300))).toHaveLength(140);
  });
});
