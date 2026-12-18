import { eq } from 'drizzle-orm';
import { env } from '../../config/env.js';
import { db } from '../../db/client.js';
import { users, type AssistantApp, type AssistantHandoffReason } from '../../db/schema/index.js';
import { mailer } from '../../integrations/mailer.js';
import { logger } from '../../lib/logger.js';

/**
 * Emails the support team. When a person is needed (a handoff, an emergency
 * message, a new message while she waits) it goes to ASSISTANT_HANDOFF_EMAIL;
 * feedback and the monthly spend cap go to ASSISTANT_TEAM_EMAIL. Best effort and in the
 * background: an email never slows or fails the chat. No health details from
 * the conversation go in the email, only who, what kind, and a link.
 */

const APP_NAME: Record<AssistantApp, string> = { instant_doctor: 'Instant Doctor', mama_cares: 'Mama Cares', web: 'Website' };

const REASON: Record<AssistantHandoffReason, { title: string; text: string; urgent?: boolean }> = {
  user_request: { title: 'Someone asked for a person', text: 'They asked to talk to a person from the team in the app help chat.' },
  unresolved: { title: 'The assistant needs a person', text: "The assistant couldn't resolve their question and asked the team to join." },
  complaint: { title: 'A complaint needs a person', text: 'They made a complaint in the app help chat. A person should reply.', urgent: true },
  distress: { title: 'Someone seems to be struggling', text: 'Their message sounded distressed. A person should reply soon.', urgent: true },
  emergency: { title: 'Emergency message', text: 'Their message looked like an emergency. The assistant gave emergency numbers.', urgent: true },
};

const adminUrl = (path: string) => `${env.ADMIN_URL.replace(/\/$/, '')}${path}`;
export const conversationLink = (conversationId: string) => adminUrl(`/assistant?c=${encodeURIComponent(conversationId)}`);

async function who(userId: string | null): Promise<Array<[string, string]>> {
  if (!userId) return [['Person', 'Not signed in (website)']];
  const [u] = await db
    .select({ firstName: users.firstName, lastName: users.lastName, email: users.email })
    .from(users)
    .where(eq(users.id, userId));
  if (!u) return [['Person', 'Deleted account']];
  const name = [u.firstName, u.lastName].filter(Boolean).join(' ') || 'No name yet';
  return [
    ['Person', name],
    ['Email', u.email],
  ];
}

/** Runs in the background; logs, never throws. */
function inBackground(task: () => Promise<void>) {
  pending = pending.then(task).catch((err: unknown) => logger.error({ err }, 'Assistant team email failed'));
}
let pending: Promise<void> = Promise.resolve();
/** For tests: wait until queued emails are handed to the mailer. */
export const teamEmailsSettled = () => pending;

export function notifyHandoff(input: { userId: string; app: AssistantApp; conversationId: string; reason: AssistantHandoffReason }) {
  inBackground(async () => {
    const r = REASON[input.reason];
    await mailer.opsAssistantAlert(env.ASSISTANT_HANDOFF_EMAIL, {
      subject: `${r.urgent ? '[Urgent] ' : ''}[${APP_NAME[input.app]} help] ${r.title}`,
      title: r.title,
      intro: r.text,
      urgent: r.urgent,
      rows: [['App', APP_NAME[input.app]], ...(await who(input.userId))],
      link: conversationLink(input.conversationId),
      linkLabel: 'Open the chat and reply',
      at: new Date(),
    });
  });
}

/** An emergency message: the assistant has already shown emergency numbers. */
export function notifyEmergency(input: { userId: string; app: AssistantApp; conversationId: string }) {
  notifyHandoff({ ...input, reason: 'emergency' });
}

/** She wrote again while waiting for the team: at most one email per chat every 30 minutes. */
const WAITING_EMAIL_GAP_MS = 30 * 60_000;
const lastWaitingEmail = new Map<string, number>();
export function notifyMessageWhileWaiting(input: { userId: string; app: AssistantApp; conversationId: string }, now = Date.now()) {
  const last = lastWaitingEmail.get(input.conversationId);
  if (last !== undefined && now - last < WAITING_EMAIL_GAP_MS) return;
  lastWaitingEmail.set(input.conversationId, now);
  if (lastWaitingEmail.size > 5000) lastWaitingEmail.delete(lastWaitingEmail.keys().next().value!);
  inBackground(async () => {
    await mailer.opsAssistantAlert(env.ASSISTANT_HANDOFF_EMAIL, {
      subject: `[${APP_NAME[input.app]} help] New message while waiting for the team`,
      title: 'New message while waiting for the team',
      intro: 'They wrote again in a chat that is waiting for a person.',
      rows: [['App', APP_NAME[input.app]], ...(await who(input.userId))],
      link: conversationLink(input.conversationId),
      linkLabel: 'Open the chat and reply',
      at: new Date(),
    });
  });
}

const SOURCE: Record<string, string> = {
  survey: 'Survey (why they have not booked)',
  onboarding: 'Check-in (is anything hard to use?)',
  assistant: 'From the help chat',
};

export function notifyFeedback(input: {
  userId: string | null;
  app: AssistantApp;
  source: string;
  reasons: string[];
  comment?: string | null;
  contactConsent: boolean;
}) {
  inBackground(async () => {
    await mailer.opsAssistantAlert(env.ASSISTANT_TEAM_EMAIL, {
      subject: `[${APP_NAME[input.app]} feedback] ${input.reasons.join(', ')}`,
      title: 'New feedback',
      intro: input.contactConsent ? 'They said the team may contact them about it.' : 'They did not ask to be contacted.',
      rows: [
        ['App', APP_NAME[input.app]],
        ['Where', SOURCE[input.source] ?? input.source],
        ['Answer', input.reasons.join('; ')],
        ['Comment', input.comment?.trim() || '—'],
        ['May contact', input.contactConsent ? 'Yes' : 'No'],
        ...(await who(input.userId)),
      ],
      link: adminUrl('/assistant/feedback'),
      linkLabel: 'See all feedback',
      at: new Date(),
    });
  });
}

/** Once per calendar month (per server): the model spend cap was reached. */
let capEmailMonth = '';
export function notifySpendCap(spentUsd: number, now = new Date()) {
  const month = now.toISOString().slice(0, 7);
  if (capEmailMonth === month) return;
  capEmailMonth = month;
  inBackground(async () => {
    await mailer.opsAssistantAlert(env.ASSISTANT_TEAM_EMAIL, {
      subject: '[Assistant] Monthly spend cap reached',
      title: 'Monthly spend cap reached',
      intro: 'The assistant has stopped calling the AI model until next month. It still answers from rules and help articles, and people can still ask for the team.',
      urgent: true,
      rows: [
        ['Spent this month', `$${spentUsd.toFixed(2)}`],
        ['Cap', `$${env.ASSISTANT_MONTHLY_SPEND_CAP_USD.toFixed(2)}`],
      ],
      link: adminUrl('/assistant/dashboard'),
      linkLabel: 'Open the assistant dashboard',
      at: now,
    });
  });
}
