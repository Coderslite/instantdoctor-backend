import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.ASSISTANT_ENABLED = 'true';
});

import { closeDatabase } from '../../src/db/client.js';
import { env } from '../../src/config/env.js';
import { setMailSink, type OutgoingMail } from '../../src/integrations/mail/transport.js';
import { setAssistantFlags } from '../../src/modules/assistant/assistant.flags.js';
import { notifyMessageWhileWaiting, notifySpendCap, teamEmailsSettled } from '../../src/modules/assistant/assistant.notify.js';
import { api, auth, createUser, resetDatabase } from '../helpers.js';

/** Team emails: a person is needed (handoff, emergency, waiting), feedback, and the spend cap. */

afterAll(() => closeDatabase());
const v1 = (path: string) => `/api/v1${path}`;
let mail: OutgoingMail[] = [];
const teamMail = async () => {
  await teamEmailsSettled();
  return mail.filter((m) => m.category === 'ops-assistant');
};

beforeEach(async () => {
  await resetDatabase();
  mail = [];
  setMailSink(async (m) => {
    mail.push(m);
  });
  await setAssistantFlags({ assistant: true, outreach: true, sales: false, mama_cares_assistant: true });
});
afterEach(() => setMailSink(undefined));

const send = (token: string, text: string, app = 'mama_cares', conversationId?: string) =>
  api().post(v1('/assistant/messages')).set(auth(token)).send({ app, text, ...(conversationId ? { conversationId } : {}) });

describe('assistant team emails', () => {
  it('asking for a person emails the team once, with a link to the chat and no message text', async () => {
    const mother = await createUser({ firstName: 'Ada', lastName: 'Obi' });
    const ask = await send(mother.token, 'Can I speak to a real person? My password reset is not working');
    expect(ask.body.reply.kind).toBe('handoff');
    const conversationId = ask.body.conversation.id as string;

    // Asking again on the same chat does not open a second request or a second email.
    await api().post(v1(`/assistant/conversations/${conversationId}/handoff`)).set(auth(mother.token)).send({});

    const sent = await teamMail();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe('contact@instantdoctor.co');
    expect(sent[0]!.subject).toBe('[Mama Cares help] Someone asked for a person');
    expect(sent[0]!.text).toContain('Ada Obi');
    expect(sent[0]!.text).toContain(`/assistant?c=${conversationId}`);
    expect(sent[0]!.text).not.toContain('password');
  });

  it('an emergency message is an urgent email without what she wrote', async () => {
    const mother = await createUser();
    const res = await send(mother.token, 'I have chest pain');
    expect(res.body.reply.kind).toBe('emergency');
    const sent = await teamMail();
    expect(sent.map((m) => m.subject)).toEqual(['[Urgent] [Mama Cares help] Emergency message']);
    expect(sent[0]!.to).toBe(env.ASSISTANT_HANDOFF_EMAIL);
    expect(sent[0]!.text).not.toMatch(/chest/i);
  });

  it('a new message while waiting for the team emails at most once every 30 minutes', async () => {
    const mother = await createUser();
    const ask = await send(mother.token, 'Can I speak to a real person?');
    const conversationId = ask.body.conversation.id as string;
    await send(mother.token, 'Hello, are you there?', 'mama_cares', conversationId);
    await send(mother.token, 'Still waiting', 'mama_cares', conversationId);
    const subjects = (await teamMail()).map((m) => m.subject);
    expect(subjects).toEqual(['[Mama Cares help] Someone asked for a person', '[Mama Cares help] New message while waiting for the team']);

    // 31 minutes later it may email again.
    notifyMessageWhileWaiting({ userId: mother.id, app: 'mama_cares', conversationId }, Date.now() + 31 * 60_000);
    expect(await teamMail()).toHaveLength(3);
    expect(new Set((await teamMail()).map((m) => m.to))).toEqual(new Set([env.ASSISTANT_HANDOFF_EMAIL]));
  });

  it('feedback and survey answers email the team; a repeat tap does not', async () => {
    const mother = await createUser({ firstName: 'Bisi' });
    const body = { app: 'mama_cares', source: 'onboarding', reasons: ['did_not_understand'], comment: 'The menu is confusing', contactConsent: true };
    expect((await api().post(v1('/assistant/feedback')).set(auth(mother.token)).send(body)).status).toBe(201);
    await api().post(v1('/assistant/feedback')).set(auth(mother.token)).send(body);

    const sent = await teamMail();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toMatch(/^\[Mama Cares feedback\] /);
    expect(sent[0]!.to).toBe(env.ASSISTANT_TEAM_EMAIL);
    expect(sent[0]!.text).toContain('The menu is confusing');
    expect(sent[0]!.text).toContain('Bisi');
    expect(sent[0]!.text).toContain('/assistant/feedback');
  });

  it('the spend cap email goes once a month', async () => {
    const now = new Date('2031-03-10T10:00:00Z');
    notifySpendCap(50.5, now);
    notifySpendCap(51, new Date('2031-03-11T10:00:00Z'));
    notifySpendCap(5, new Date('2031-04-01T10:00:00Z'));
    const sent = await teamMail();
    expect(sent.map((m) => m.subject)).toEqual(['[Assistant] Monthly spend cap reached', '[Assistant] Monthly spend cap reached']);
    expect(sent[0]!.text).toContain('$50.50');
  });

  it('ordinary questions send no email', async () => {
    const mother = await createUser();
    await send(mother.token, 'Where is the kick counter?');
    expect(await teamMail()).toHaveLength(0);
  });
});
