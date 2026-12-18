import { and, asc, count, desc, eq, inArray, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { db } from '../../db/client.js';
import {
  ASSISTANT_APPS,
  assistantConversations,
  assistantFeedbackReports,
  assistantHandoffs,
  assistantMessages,
  assistantOutreachEvents,
  assistantSalesEvents,
  assistantTokenUsage,
  FEEDBACK_REASONS,
  FEEDBACK_SOURCES,
  type AssistantAction,
  type AssistantApp,
  type AssistantCitation,
  type AssistantHandoffReason,
  type AssistantMessageKind,
  type FeedbackSource,
} from '../../db/schema/index.js';
import { forbidden, notFound } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { realtime } from '../../realtime/gateway.js';
import { setConsent } from './assistant.consent.js';
import { markOutreachReplied } from './assistant.outreach.js';
import { notifyFeedback, notifyHandoff } from './assistant.notify.js';
import { FEEDBACK_REASON_TEXT, FEEDBACK_THANKS_PERSON_TEXT, FEEDBACK_THANKS_TEXT } from './assistant.texts.js';

type Conversation = typeof assistantConversations.$inferSelect;
type Message = typeof assistantMessages.$inferSelect;

export const serializeMessage = (m: Message) => ({
  id: m.id,
  conversationId: m.conversationId,
  role: m.role,
  aiGenerated: m.aiGenerated,
  /** Shown on every assistant message: it is automated, never a person. */
  automated: m.role === 'assistant',
  kind: m.kind,
  body: m.body,
  citations: m.citations ?? [],
  actions: m.actions ?? [],
  createdAt: m.createdAt,
  readAt: m.readAt,
});

export const serializeConversation = (c: Conversation) => ({
  id: c.id,
  app: c.app,
  status: c.status,
  mode: c.mode,
  startedBy: c.startedBy,
  lastMessageAt: c.lastMessageAt,
  createdAt: c.createdAt,
});

/** A conversation of this user's; 404 for anyone else's (no hint that it exists). */
export async function ownConversation(userId: string, conversationId: string) {
  const [row] = await db.select().from(assistantConversations).where(eq(assistantConversations.id, conversationId));
  if (!row || row.userId !== userId) throw notFound('Conversation');
  return row;
}

/** The conversation to write in: the given one, else the latest open one for this app, else a new one. */
export async function conversationFor(userId: string, app: AssistantApp, conversationId?: string) {
  if (conversationId) {
    const c = await ownConversation(userId, conversationId);
    if (c.app !== app) throw forbidden('This conversation belongs to another app');
    return c;
  }
  const [latest] = await db
    .select()
    .from(assistantConversations)
    .where(and(eq(assistantConversations.userId, userId), eq(assistantConversations.app, app), sql`${assistantConversations.status} <> 'closed'`))
    .orderBy(desc(assistantConversations.lastMessageAt), desc(assistantConversations.createdAt))
    .limit(1);
  if (latest) return latest;
  const id = newId();
  await db.insert(assistantConversations).values({ id, userId, app, lastMessageAt: new Date() });
  const [created] = await db.select().from(assistantConversations).where(eq(assistantConversations.id, id));
  return created!;
}

export interface NewMessage {
  conversationId: string;
  role: 'user' | 'assistant' | 'staff';
  body: string;
  kind?: AssistantMessageKind;
  aiGenerated?: boolean;
  citations?: AssistantCitation[];
  actions?: AssistantAction[];
  staffAdminId?: string;
}

export async function addMessage(input: NewMessage) {
  // Millisecond order matters for display: never write two messages with the same timestamp.
  const [last] = await db
    .select({ at: assistantMessages.createdAt })
    .from(assistantMessages)
    .where(eq(assistantMessages.conversationId, input.conversationId))
    .orderBy(desc(assistantMessages.createdAt))
    .limit(1);
  const createdAt = new Date(Math.max(Date.now(), (last?.at.getTime() ?? 0) + 1));
  const row = {
    id: newId(),
    conversationId: input.conversationId,
    role: input.role,
    body: input.body,
    kind: input.kind ?? 'text',
    aiGenerated: input.aiGenerated ?? false,
    citations: input.citations?.length ? input.citations : null,
    actions: input.actions?.length ? input.actions : null,
    staffAdminId: input.staffAdminId ?? null,
    createdAt,
  };
  await db.insert(assistantMessages).values(row);
  await db.update(assistantConversations).set({ lastMessageAt: createdAt }).where(eq(assistantConversations.id, input.conversationId));
  const [saved] = await db.select().from(assistantMessages).where(eq(assistantMessages.id, row.id));
  return saved!;
}

export async function listMessages(conversationId: string, limit = 100) {
  const rows = await db
    .select()
    .from(assistantMessages)
    .where(eq(assistantMessages.conversationId, conversationId))
    .orderBy(desc(assistantMessages.createdAt))
    .limit(limit);
  return rows.reverse();
}

/** The user's latest conversation in this app with its messages, or null. Marks assistant and staff messages read. */
export async function currentConversation(userId: string, app: AssistantApp) {
  const [latest] = await db
    .select()
    .from(assistantConversations)
    .where(and(eq(assistantConversations.userId, userId), eq(assistantConversations.app, app)))
    .orderBy(desc(assistantConversations.lastMessageAt), desc(assistantConversations.createdAt))
    .limit(1);
  if (!latest) return { conversation: null, messages: [] };
  return conversationWithMessages(userId, latest.id);
}

export async function conversationWithMessages(userId: string, conversationId: string) {
  const conversation = await ownConversation(userId, conversationId);
  await db
    .update(assistantMessages)
    .set({ readAt: new Date() })
    .where(and(eq(assistantMessages.conversationId, conversationId), sql`${assistantMessages.role} <> 'user'`, sql`${assistantMessages.readAt} IS NULL`));
  const messages = await listMessages(conversationId);
  return { conversation: serializeConversation(conversation), messages: messages.map(serializeMessage) };
}

export async function unreadCount(userId: string, app: AssistantApp) {
  const [row] = await db
    .select({ n: count() })
    .from(assistantMessages)
    .innerJoin(assistantConversations, eq(assistantConversations.id, assistantMessages.conversationId))
    .where(
      and(
        eq(assistantConversations.userId, userId),
        eq(assistantConversations.app, app),
        sql`${assistantMessages.role} <> 'user'`,
        sql`${assistantMessages.readAt} IS NULL`,
      ),
    );
  return row?.n ?? 0;
}

// ─── Handoff ─────────────────────────────────────────────────────────────────

/** Puts the conversation in the admin queue (once; a second request keeps the first). */
export async function requestHandoff(conversation: Conversation, reason: AssistantHandoffReason, note?: string | null) {
  const [open] = await db
    .select()
    .from(assistantHandoffs)
    .where(and(eq(assistantHandoffs.conversationId, conversation.id), inArray(assistantHandoffs.status, ['open', 'assigned'])))
    .limit(1);
  if (open) return { handoff: open, created: false };
  const id = newId();
  await db.insert(assistantHandoffs).values({
    id,
    conversationId: conversation.id,
    userId: conversation.userId,
    reason,
    note: note?.slice(0, 500) ?? null,
  });
  await db.update(assistantConversations).set({ status: 'handoff' }).where(eq(assistantConversations.id, conversation.id));
  // Never contact someone who complained or was in distress.
  if (reason === 'distress' || reason === 'complaint' || reason === 'emergency')
    await setConsent(conversation.userId, 'outreach', false, reason === 'complaint' ? 'complaint' : 'distress', conversation.app);
  const [handoff] = await db.select().from(assistantHandoffs).where(eq(assistantHandoffs.id, id));
  notifyHandoff({ userId: conversation.userId, app: conversation.app, conversationId: conversation.id, reason });
  return { handoff: handoff!, created: true };
}

export function emitToUser(userId: string, message: Message, app: AssistantApp) {
  realtime.toUser(userId, 'assistant:message', { ...serializeMessage(message), app });
}

// ─── Feedback ────────────────────────────────────────────────────────────────

export const feedbackSchema = z
  .object({
    app: z.enum(ASSISTANT_APPS).default('instant_doctor'),
    source: z.enum(FEEDBACK_SOURCES).default('survey'),
    reasons: z.array(z.enum(FEEDBACK_REASONS)).min(1).max(FEEDBACK_REASONS.length),
    comment: z.string().trim().max(2000).optional(),
    /** Unchecked by default in every app. */
    contactConsent: z.boolean().default(false),
    /** Sent from a chat button: the answer is shown in that chat and the button is retired. */
    conversationId: z.string().min(1).max(36).optional(),
  })
  .strict();

export const dismissFeedbackSchema = z
  .object({ app: z.enum(ASSISTANT_APPS).default('instant_doctor'), source: z.enum(FEEDBACK_SOURCES).default('survey') })
  .strict();

/** Whether to offer this survey now: once per user, never after they answered or dismissed it. */
export async function feedbackPromptDue(userId: string, app: AssistantApp, source: FeedbackSource) {
  const [row] = await db
    .select({ n: count() })
    .from(assistantFeedbackReports)
    .where(and(eq(assistantFeedbackReports.userId, userId), eq(assistantFeedbackReports.app, app), eq(assistantFeedbackReports.source, source)));
  return (row?.n ?? 0) === 0;
}

/** Whether any message in the conversation still offers a button of this type. */
async function offersAction(conversationId: string, type: AssistantAction['type']) {
  const rows = await db.select({ actions: assistantMessages.actions }).from(assistantMessages).where(eq(assistantMessages.conversationId, conversationId));
  return rows.some((r) => (r.actions ?? []).some((a) => a.type === type));
}

/** Takes used buttons off every message in a conversation, so they can't be pressed twice. */
export async function retireActions(conversationId: string, types: AssistantAction['type'][]) {
  const rows = await db
    .select({ id: assistantMessages.id, actions: assistantMessages.actions })
    .from(assistantMessages)
    .where(eq(assistantMessages.conversationId, conversationId));
  for (const r of rows) {
    const actions = r.actions ?? [];
    const kept = actions.filter((a) => !types.includes(a.type));
    if (kept.length !== actions.length)
      await db.update(assistantMessages).set({ actions: kept.length ? kept : null }).where(eq(assistantMessages.id, r.id));
  }
}

async function latestReport(userId: string, app: AssistantApp, source: FeedbackSource) {
  const [row] = await db
    .select({ id: assistantFeedbackReports.id })
    .from(assistantFeedbackReports)
    .where(
      and(
        eq(assistantFeedbackReports.userId, userId),
        eq(assistantFeedbackReports.app, app),
        eq(assistantFeedbackReports.source, source),
        eq(assistantFeedbackReports.status, 'submitted'),
      ),
    )
    .orderBy(desc(assistantFeedbackReports.createdAt))
    .limit(1);
  return row ?? null;
}

/**
 * Saves a feedback answer. From a chat button (`conversationId`), the answer
 * and a thank-you are written into that chat, so the assistant and the team
 * see it, and the button is taken away. Sending the same answer twice
 * (a double tap, or an old screen) saves it once.
 */
export async function submitFeedback(userId: string | null, input: z.infer<typeof feedbackSchema>) {
  const conversation = userId && input.conversationId ? await ownConversation(userId, input.conversationId) : null;
  if (userId && conversation && !(await offersAction(conversation.id, 'feedback'))) {
    const existing = await latestReport(userId, input.app, input.source);
    if (existing) return { id: existing.id, submitted: true, duplicate: true, messages: [] };
  }
  if (userId && !conversation && input.source === 'onboarding') {
    // The one-time "is anything hard to use?" question: one answer per person.
    const existing = await latestReport(userId, input.app, 'onboarding');
    if (existing) return { id: existing.id, submitted: true, duplicate: true, messages: [] };
  }
  const id = newId();
  await db.insert(assistantFeedbackReports).values({
    id,
    userId,
    app: input.app,
    source: input.source,
    status: 'submitted',
    reasons: [...new Set(input.reasons)],
    comment: input.comment || null,
    contactConsent: input.contactConsent,
  });
  if (userId && input.contactConsent) await setConsent(userId, 'survey_contact', true, 'survey', input.app);
  notifyFeedback({
    userId,
    app: input.app,
    source: input.source,
    reasons: [...new Set(input.reasons)].map((r) => FEEDBACK_REASON_TEXT[r] ?? r),
    comment: input.comment,
    contactConsent: input.contactConsent,
  });
  if (!conversation) return { id, submitted: true, duplicate: false, messages: [] };

  await markOutreachReplied(conversation.userId);
  const reasons = [...new Set(input.reasons)].map((r) => FEEDBACK_REASON_TEXT[r] ?? r).join('; ');
  const comment = input.comment?.trim();
  const mine = await addMessage({
    conversationId: conversation.id,
    role: 'user',
    body: `I told the team: ${reasons}.${comment ? `\n"${comment}"` : ''}`,
  });
  await retireActions(conversation.id, ['feedback']);
  const canAskPerson = conversation.status !== 'handoff' && (await offersAction(conversation.id, 'handoff'));
  const thanks = await addMessage({
    conversationId: conversation.id,
    role: 'assistant',
    body: canAskPerson ? FEEDBACK_THANKS_PERSON_TEXT : FEEDBACK_THANKS_TEXT,
  });
  return { id, submitted: true, duplicate: false, messages: [serializeMessage(mine), serializeMessage(thanks)] };
}

export async function dismissFeedback(userId: string, input: z.infer<typeof dismissFeedbackSchema>) {
  if (!(await feedbackPromptDue(userId, input.app, input.source))) return { dismissed: true };
  await db.insert(assistantFeedbackReports).values({ id: newId(), userId, app: input.app, source: input.source, status: 'dismissed' });
  return { dismissed: true };
}

// ─── Deletion and retention ──────────────────────────────────────────────────

/**
 * The user's "delete my assistant data" request. Transcripts, handoffs,
 * feedback and outreach history are deleted; offer statistics and cost rows
 * are kept without the user's id. Consent answers are kept so an opt-out
 * keeps working.
 */
export async function deleteUserData(userId: string) {
  const conversations = await db
    .select({ id: assistantConversations.id })
    .from(assistantConversations)
    .where(eq(assistantConversations.userId, userId));
  const ids = conversations.map((c) => c.id);
  return db.transaction(async (tx) => {
    if (ids.length) {
      await tx.update(assistantTokenUsage).set({ conversationId: null }).where(inArray(assistantTokenUsage.conversationId, ids));
      await tx.delete(assistantOutreachEvents).where(eq(assistantOutreachEvents.userId, userId));
      await tx.delete(assistantHandoffs).where(inArray(assistantHandoffs.conversationId, ids));
      await tx.delete(assistantMessages).where(inArray(assistantMessages.conversationId, ids));
      await tx.delete(assistantConversations).where(inArray(assistantConversations.id, ids));
    } else {
      await tx.delete(assistantOutreachEvents).where(eq(assistantOutreachEvents.userId, userId));
    }
    const [feedback] = await tx.delete(assistantFeedbackReports).where(eq(assistantFeedbackReports.userId, userId));
    await tx.update(assistantSalesEvents).set({ userId: null }).where(eq(assistantSalesEvents.userId, userId));
    await tx.update(assistantTokenUsage).set({ userId: null }).where(eq(assistantTokenUsage.userId, userId));
    return { deleted: true, conversations: ids.length, feedbackReports: feedback.affectedRows };
  });
}

/** Deletes transcripts whose last message is older than ASSISTANT_RETENTION_DAYS. */
export async function purgeExpiredTranscripts(now = new Date()) {
  const cutoff = new Date(now.getTime() - env.ASSISTANT_RETENTION_DAYS * 24 * 3_600_000);
  const old = await db
    .select({ id: assistantConversations.id })
    .from(assistantConversations)
    .where(
      or(
        lt(assistantConversations.lastMessageAt, cutoff),
        and(sql`${assistantConversations.lastMessageAt} IS NULL`, lt(assistantConversations.createdAt, cutoff)),
      ),
    )
    .orderBy(asc(assistantConversations.createdAt))
    .limit(1000);
  if (old.length === 0) return 0;
  const ids = old.map((o) => o.id);
  await db.update(assistantTokenUsage).set({ conversationId: null }).where(inArray(assistantTokenUsage.conversationId, ids));
  await db.delete(assistantConversations).where(inArray(assistantConversations.id, ids)); // messages and handoffs cascade
  return ids.length;
}
