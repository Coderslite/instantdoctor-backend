import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.ASSISTANT_ENABLED = 'true';
});

const emitted = vi.hoisted(() => [] as Array<{ userId: string; event: string; payload: Record<string, unknown> }>);
vi.mock('../../src/realtime/gateway.js', () => ({
  realtime: {
    toUser: vi.fn((userId: string, event: string, payload: Record<string, unknown>) => emitted.push({ userId, event, payload })),
    toAppointment: vi.fn(),
  },
  initRealtime: vi.fn(),
  closeRealtime: vi.fn(async () => {}),
}));

import { closeDatabase } from '../../src/db/client.js';
import { setAssistantFlags } from '../../src/modules/assistant/assistant.flags.js';
import { TYPING_MS, userIsTyping } from '../../src/modules/assistant/assistant.typing.js';
import { adminToken, api, auth, createUser, resetDatabase } from '../helpers.js';

/** "Typing…" both ways: her typing shows in the admin; the team's typing reaches her app. */

afterAll(() => closeDatabase());
const v1 = (path: string) => `/api/v1${path}`;

beforeEach(async () => {
  await resetDatabase();
  emitted.length = 0;
  await setAssistantFlags({ assistant: true, outreach: true, sales: false, mama_cares_assistant: true });
});

async function chat() {
  const mother = await createUser();
  const res = await api().post(v1('/assistant/messages')).set(auth(mother.token)).send({ app: 'mama_cares', text: 'Where is the kick counter?' });
  return { mother, conversationId: res.body.conversation.id as string };
}

describe('assistant typing', () => {
  it('her typing shows in the admin, stops when she stops or sends, and expires on its own', async () => {
    const { mother, conversationId } = await chat();
    const admin = await adminToken('support');
    const live = () => api().get(v1(`/admin/assistant/conversations/${conversationId}/live`)).set(auth(admin));

    expect((await live()).body).toMatchObject({ userTyping: false, lastMessageAt: expect.any(String) });
    expect((await api().post(v1(`/assistant/conversations/${conversationId}/typing`)).set(auth(mother.token)).send({ typing: true })).status).toBe(204);
    expect((await live()).body.userTyping).toBe(true);
    expect(userIsTyping(conversationId, Date.now() + TYPING_MS + 1)).toBe(false);

    await api().post(v1(`/assistant/conversations/${conversationId}/typing`)).set(auth(mother.token)).send({ typing: false });
    expect((await live()).body.userTyping).toBe(false);

    // Sending clears it, and lastMessageAt moves so the admin reloads the chat.
    const before = (await live()).body.lastMessageAt;
    await api().post(v1(`/assistant/conversations/${conversationId}/typing`)).set(auth(mother.token)).send({});
    await new Promise((r) => setTimeout(r, 1100));
    await api().post(v1('/assistant/messages')).set(auth(mother.token)).send({ app: 'mama_cares', conversationId, text: 'Thanks' });
    const after = (await live()).body;
    expect(after.userTyping).toBe(false);
    expect(after.lastMessageAt).not.toBe(before);
  });

  it("only her own chat; someone else's is not found", async () => {
    const { conversationId } = await chat();
    const other = await createUser();
    expect((await api().post(v1(`/assistant/conversations/${conversationId}/typing`)).set(auth(other.token)).send({})).status).toBe(404);
    expect(userIsTyping(conversationId)).toBe(false);
  });

  it("the team's typing reaches her app as assistant:typing; a read-only role cannot send it", async () => {
    const { mother, conversationId } = await chat();
    const support = await adminToken('support');
    const res = await api().post(v1(`/admin/assistant/conversations/${conversationId}/typing`)).set(auth(support)).send({ typing: true });
    expect(res.status).toBe(200);
    expect(emitted.filter((e) => e.event === 'assistant:typing')).toEqual([
      { userId: mother.id, event: 'assistant:typing', payload: { conversationId, app: 'mama_cares', from: 'staff', typing: true, expiresInMs: TYPING_MS } },
    ]);

    const marketer = await adminToken('marketer');
    expect((await api().post(v1(`/admin/assistant/conversations/${conversationId}/typing`)).set(auth(marketer)).send({})).status).toBe(403);
  });
});
