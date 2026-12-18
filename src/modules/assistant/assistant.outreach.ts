import { and, count, desc, eq, isNotNull, isNull, ne, notExists, or, sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import {
  appointments,
  assistantConversations,
  assistantFeedbackReports,
  assistantMessages,
  assistantOutreachEvents,
  users,
  type AssistantAction,
  type AssistantApp,
} from '../../db/schema/index.js';
import { sendPush } from '../../integrations/push.js';
import { newId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import { realtime } from '../../realtime/gateway.js';
import { clockIn } from './assistant.budget.js';
import { outreachBlocked } from './assistant.consent.js';
import { getAssistantFlags } from './assistant.flags.js';
import { pushAssistantMessage } from './assistant.push.js';
import { AUTOMATED_LABEL, checkInActions, GREETING_TEXT, MAMA_CARES_CHECK_IN } from './assistant.texts.js';

/**
 * Proactive messages from the assistant. The policy below is a pure function
 * so every rule is tested on its own (tests/assistant/classifier-cases.json):
 *   - only to registered users who have not booked;
 *   - in-app first, push only to users who already have the assistant (and a push token);
 *   - never between 20:00 and 08:00 on the person's own clock (their app's
 *     time zone); pushes only go to people whose time zone we know;
 *   - at most one a week, and none after two in a row went unanswered;
 *   - never after an opt-out, a complaint or a sign of distress.
 * No SMS or email is ever sent from here.
 */

export const OUTREACH_WEEK_MS = 7 * 24 * 3_600_000;
export const OUTREACH_MAX_UNREPLIED = 2;
export const QUIET_START_HOUR = 20;
export const QUIET_END_HOUR = 8;

/** Whether it is night for someone in this IANA time zone. */
export const inQuietHours = (now: Date, timeZone: string) => {
  const { hour } = clockIn(now, timeZone);
  return hour >= QUIET_START_HOUR || hour < QUIET_END_HOUR;
};

export interface OutreachState {
  flagOn: boolean;
  /** Opted out, complained or showed distress. */
  blocked: boolean;
  hasBooked: boolean;
  lastSentAt: Date | null;
  /** Proactive messages in a row (most recent first) that got no reply. */
  unrepliedInARow: number;
  /** Their IANA time zone, or null when no app has told us yet. */
  timeZone: string | null;
}

export function mayContact(state: OutreachState, now: Date): boolean {
  if (!state.flagOn || state.blocked || state.hasBooked) return false;
  // Unknown zone: only reached in the app while they are using it (pushes need a zone).
  if (state.timeZone && inQuietHours(now, state.timeZone)) return false;
  if (state.lastSentAt && now.getTime() - state.lastSentAt.getTime() < OUTREACH_WEEK_MS) return false;
  return state.unrepliedInARow < OUTREACH_MAX_UNREPLIED;
}

async function hasBooked(userId: string) {
  const [row] = await db.select({ n: count() }).from(appointments).where(eq(appointments.userId, userId));
  return (row?.n ?? 0) > 0;
}

/** The time zone their app last sent, kept on their assistant conversations. */
export async function knownTimeZone(userId: string): Promise<string | null> {
  const [row] = await db
    .select({ timeZone: assistantConversations.timeZone })
    .from(assistantConversations)
    .where(and(eq(assistantConversations.userId, userId), isNotNull(assistantConversations.timeZone)))
    .orderBy(desc(assistantConversations.updatedAt))
    .limit(1);
  return row?.timeZone ?? null;
}

/** Keeps their time zone up to date when their app tells us (X-Timezone). */
export async function rememberTimeZone(userId: string, timeZone: string) {
  await db
    .update(assistantConversations)
    .set({ timeZone })
    .where(
      and(
        eq(assistantConversations.userId, userId),
        or(isNull(assistantConversations.timeZone), ne(assistantConversations.timeZone, timeZone)),
      ),
    );
}

/** `timeZone`: what their app sent with this request, if anything; otherwise the last one we know. */
export async function outreachState(userId: string, timeZone: string | null = null): Promise<OutreachState> {
  const [flags, blocked, booked, events, known] = await Promise.all([
    getAssistantFlags(),
    outreachBlocked(userId),
    hasBooked(userId),
    db
      .select({ status: assistantOutreachEvents.status, createdAt: assistantOutreachEvents.createdAt })
      .from(assistantOutreachEvents)
      .where(eq(assistantOutreachEvents.userId, userId))
      .orderBy(desc(assistantOutreachEvents.createdAt))
      .limit(10),
    timeZone ? Promise.resolve(timeZone) : knownTimeZone(userId),
  ]);
  let unreplied = 0;
  for (const e of events) {
    if (e.status !== 'sent') break;
    unreplied++;
  }
  return {
    flagOn: flags.outreach,
    blocked,
    hasBooked: booked,
    lastSentAt: events[0]?.createdAt ?? null,
    unrepliedInARow: unreplied,
    timeZone: known,
  };
}

/** The user wrote back: every proactive message so far counts as answered. */
export async function markOutreachReplied(userId: string) {
  await db
    .update(assistantOutreachEvents)
    .set({ status: 'replied', repliedAt: new Date() })
    .where(and(eq(assistantOutreachEvents.userId, userId), eq(assistantOutreachEvents.status, 'sent')));
}

/** Labelled so nobody mistakes it for a person. */
export const outreachText = (app: AssistantApp) => `${AUTOMATED_LABEL}: ${GREETING_TEXT[app]}`;

async function startOutreachConversation(
  userId: string,
  app: AssistantApp,
  channel: 'in_app' | 'push',
  message: { body: string; actions?: AssistantAction[] } = { body: outreachText(app) },
  timeZone: string | null = null,
) {
  const now = new Date();
  const conversationId = newId();
  const messageId = newId();
  await db.transaction(async (tx) => {
    await tx.insert(assistantConversations).values({ id: conversationId, userId, app, startedBy: 'assistant', timeZone, lastMessageAt: now });
    await tx.insert(assistantMessages).values({
      id: messageId,
      conversationId,
      role: 'assistant',
      aiGenerated: false,
      kind: 'greeting',
      body: message.body,
      actions: message.actions ?? null,
      createdAt: now,
    });
    await tx.insert(assistantOutreachEvents).values({ id: newId(), userId, app, channel, conversationId, createdAt: now });
  });
  return { conversationId, messageId };
}

/**
 * The in-app greeting, asked for by the app when the user opens it. Returns
 * the greeting conversation, or null when the rules say not now.
 */
export async function inAppGreeting(userId: string, app: AssistantApp, now = new Date(), timeZone: string | null = null) {
  if (app === 'web') return null;
  const state = await outreachState(userId, timeZone);
  if (!mayContact(state, now)) return null;
  const { conversationId } = await startOutreachConversation(userId, app, 'in_app', undefined, state.timeZone);
  return conversationId;
}

const CHECK_IN_MIN_ACCOUNT_AGE_MS = 24 * 3_600_000;

/**
 * Mama Cares reaches out once: "is anything hard to use?", with the feedback
 * form and a person one tap away. Not a sales message and never about her
 * pregnancy. Only with outreach on, outside her quiet hours, a day or more after
 * she joined, never after she opted out, complained or seemed distressed,
 * and never once she has answered or dismissed the question.
 */
export async function mamaCaresCheckIn(userId: string, now = new Date(), timeZone: string | null = null) {
  const flags = await getAssistantFlags();
  if (!flags.outreach || !flags.mama_cares_assistant) return null;
  const zone = timeZone ?? (await knownTimeZone(userId));
  if (zone && inQuietHours(now, zone)) return null;
  const [blocked, [user], [asked], [answered]] = await Promise.all([
    outreachBlocked(userId),
    db.select({ createdAt: users.createdAt }).from(users).where(eq(users.id, userId)),
    db
      .select({ n: count() })
      .from(assistantOutreachEvents)
      .where(and(eq(assistantOutreachEvents.userId, userId), eq(assistantOutreachEvents.app, 'mama_cares'))),
    db
      .select({ n: count() })
      .from(assistantFeedbackReports)
      .where(and(eq(assistantFeedbackReports.userId, userId), eq(assistantFeedbackReports.app, 'mama_cares'))),
  ]);
  if (blocked || !user || (asked?.n ?? 0) > 0 || (answered?.n ?? 0) > 0) return null;
  if (now.getTime() - user.createdAt.getTime() < CHECK_IN_MIN_ACCOUNT_AGE_MS) return null;
  const { conversationId } = await startOutreachConversation(
    userId,
    'mama_cares',
    'in_app',
    { body: `${AUTOMATED_LABEL}: ${MAMA_CARES_CHECK_IN}`, actions: checkInActions() },
    zone,
  );
  return conversationId;
}

/**
 * Test tool (admin, never in production): sends the Mama Cares check-in to
 * one account now, skipping the timing rules (a day after joining, once only,
 * quiet hours, once a week) so the team can see it in the app. Still needs
 * the Mama Cares assistant switched on.
 */
export async function sendTestCheckIn(userId: string) {
  const { conversationId, messageId } = await startOutreachConversation(
    userId,
    'mama_cares',
    'in_app',
    { body: `${AUTOMATED_LABEL}: ${MAMA_CARES_CHECK_IN}`, actions: checkInActions() },
    await knownTimeZone(userId),
  );
  realtime.toUser(userId, 'assistant:message', { conversationId, messageId, app: 'mama_cares' });
  const pushed = await pushAssistantMessage(userId, 'mama_cares', {
    id: messageId,
    conversationId,
    role: 'assistant',
    body: `${AUTOMATED_LABEL}: ${MAMA_CARES_CHECK_IN}`,
  });
  return { conversationId, pushed };
}

/**
 * Test tool: the Instant Doctor outreach greeting now, in the chat and as the
 * same push the outreach job sends (when the account has a push token).
 */
export async function sendTestGreeting(userId: string) {
  const [user] = await db.select({ fcmToken: users.fcmToken }).from(users).where(eq(users.id, userId));
  const token = user?.fcmToken?.trim() || null;
  const { conversationId, messageId } = await startOutreachConversation(
    userId,
    'instant_doctor',
    token ? 'push' : 'in_app',
    undefined,
    await knownTimeZone(userId),
  );
  realtime.toUser(userId, 'assistant:message', { conversationId, messageId, app: 'instant_doctor' });
  if (token) await sendPush([token], { ...OUTREACH_PUSH, data: { type: 'assistant', conversationId, app: 'instant_doctor' } });
  return { conversationId, pushed: Boolean(token) };
}

/** Test tool: why the outreach greeting would not reach them now, in plain words (empty: it would). */
export async function greetingBlockers(userId: string, now = new Date()) {
  const state = await outreachState(userId);
  const [user] = await db.select({ fcmToken: users.fcmToken }).from(users).where(eq(users.id, userId));
  const reasons: string[] = [];
  if (!state.flagOn) reasons.push('The Outreach switch is off.');
  if (state.blocked) reasons.push('They opted out, complained or seemed distressed.');
  if (state.hasBooked) reasons.push('They have already booked (outreach is only for people who have not).');
  if (state.timeZone && inQuietHours(now, state.timeZone)) reasons.push(`It is night for them (${state.timeZone}).`);
  if (state.lastSentAt && now.getTime() - state.lastSentAt.getTime() < OUTREACH_WEEK_MS) reasons.push('They got an outreach message in the last 7 days.');
  if (state.unrepliedInARow >= OUTREACH_MAX_UNREPLIED) reasons.push(`They did not reply to the last ${OUTREACH_MAX_UNREPLIED}.`);
  if (!user?.fcmToken?.trim()) reasons.push('No push token: they would only see it in the app, when they open it.');
  else if (!state.timeZone) reasons.push('Their time zone is unknown, so no push (they would see it in the app).');
  return reasons;
}

/** Test tool: why the Mama Cares check-in would not be sent now, in plain words (empty: it would). */
export async function checkInBlockers(userId: string, now = new Date()) {
  const flags = await getAssistantFlags();
  const zone = await knownTimeZone(userId);
  const [blocked, [user], [asked], [answered]] = await Promise.all([
    outreachBlocked(userId),
    db.select({ createdAt: users.createdAt }).from(users).where(eq(users.id, userId)),
    db
      .select({ n: count() })
      .from(assistantOutreachEvents)
      .where(and(eq(assistantOutreachEvents.userId, userId), eq(assistantOutreachEvents.app, 'mama_cares'))),
    db
      .select({ n: count() })
      .from(assistantFeedbackReports)
      .where(and(eq(assistantFeedbackReports.userId, userId), eq(assistantFeedbackReports.app, 'mama_cares'))),
  ]);
  const reasons: string[] = [];
  if (!flags.outreach) reasons.push('The Outreach switch is off.');
  if (blocked) reasons.push('She opted out, complained or seemed distressed.');
  if ((asked?.n ?? 0) > 0) reasons.push('She has had the check-in already (it is sent once).');
  if ((answered?.n ?? 0) > 0) reasons.push('She has already given feedback.');
  if (user && now.getTime() - user.createdAt.getTime() < CHECK_IN_MIN_ACCOUNT_AGE_MS) reasons.push('She joined less than a day ago.');
  if (zone && inQuietHours(now, zone)) reasons.push(`It is night for her (${zone}).`);
  return reasons;
}

/**
 * Push follow-up for Instant Doctor users who already have the assistant
 * (they opened it before, so their app can show it) and a push token. Mama
 * Cares shares the same account and push token field, so it gets in-app
 * messages only, never pushes from here. The job runs every 15 minutes, so
 * each person is reached during their own daytime; people whose time zone we
 * don't know get no push.
 */
/** The push the outreach job sends (Instant Doctor). */
export const OUTREACH_PUSH = {
  title: 'Instant Doctor assistant (automated)',
  body: 'Need a hand getting started? Tap to ask me how the app works.',
};

export async function runOutreachPushes(now = new Date(), limit = 200) {
  const flags = await getAssistantFlags();
  if (!flags.outreach || !flags.assistant) return 0;
  const candidates = await db
    .selectDistinct({ id: users.id, fcmToken: users.fcmToken })
    .from(users)
    .innerJoin(assistantConversations, eq(assistantConversations.userId, users.id))
    .where(
      and(
        eq(users.role, 'user'),
        isNotNull(users.fcmToken),
        ne(users.fcmToken, ''),
        eq(assistantConversations.app, 'instant_doctor'),
        isNotNull(assistantConversations.timeZone),
        notExists(db.select({ id: appointments.id }).from(appointments).where(eq(appointments.userId, users.id))),
        notExists(
          db
            .select({ id: assistantOutreachEvents.id })
            .from(assistantOutreachEvents)
            .where(
              and(
                eq(assistantOutreachEvents.userId, users.id),
                sql`${assistantOutreachEvents.createdAt} > ${new Date(now.getTime() - OUTREACH_WEEK_MS)}`,
              ),
            ),
        ),
      ),
    )
    .limit(limit);
  let sent = 0;
  for (const user of candidates) {
    const state = await outreachState(user.id);
    if (!state.timeZone || !mayContact(state, now)) continue;
    const { conversationId, messageId } = await startOutreachConversation(user.id, 'instant_doctor', 'push', undefined, state.timeZone);
    realtime.toUser(user.id, 'assistant:message', { conversationId, messageId, app: 'instant_doctor' });
    await sendPush([user.fcmToken], { ...OUTREACH_PUSH, data: { type: 'assistant', conversationId, app: 'instant_doctor' } });
    sent++;
  }
  if (sent) logger.info({ sent }, 'Assistant outreach pushes sent');
  return sent;
}

/** For the admin dashboard: everything proactive sent, by channel and app. */
export async function outreachTotals(since: Date) {
  return db
    .select({
      app: assistantOutreachEvents.app,
      channel: assistantOutreachEvents.channel,
      status: assistantOutreachEvents.status,
      n: count(),
    })
    .from(assistantOutreachEvents)
    .where(sql`${assistantOutreachEvents.createdAt} >= ${since}`)
    .groupBy(assistantOutreachEvents.app, assistantOutreachEvents.channel, assistantOutreachEvents.status);
}
