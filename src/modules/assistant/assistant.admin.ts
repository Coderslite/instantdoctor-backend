import { and, count, desc, eq, gte, inArray, like, lte, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { db } from '../../db/client.js';
import {
  admins,
  ASSISTANT_APPS,
  ASSISTANT_HANDOFF_STATUSES,
  assistantConsentFlags,
  assistantConversations,
  assistantFeedbackReports,
  assistantHandoffs,
  assistantMessages,
  FEEDBACK_REASONS,
  FEEDBACK_SOURCES,
  users,
} from '../../db/schema/index.js';
import { conflict, notFound } from '../../lib/errors.js';
import { monthlySpendUsd, startOfMonthUtc, usageByFeature } from './assistant.budget.js';
import { outreachTotals } from './assistant.outreach.js';
import { pushAssistantMessage } from './assistant.push.js';
import { reconcileOfferPurchases, salesTotals } from './assistant.sales.js';
import { addMessage, emitToUser, listMessages, serializeConversation, serializeMessage } from './assistant.service.js';
import { getMyAccountStatus, getMyAppointments } from './assistant.tools.js';

// ─── Inbox ───────────────────────────────────────────────────────────────────

export const conversationsQuery = z.object({
  app: z.enum(ASSISTANT_APPS).optional(),
  status: z.enum(['open', 'handoff', 'closed']).optional(),
  /** Only conversations with a handoff in this state. */
  handoff: z.enum(ASSISTANT_HANDOFF_STATUSES).optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const latestHandoff = (conversationId: string) =>
  db.select().from(assistantHandoffs).where(eq(assistantHandoffs.conversationId, conversationId)).orderBy(desc(assistantHandoffs.createdAt)).limit(1);

const serializeHandoff = (h: typeof assistantHandoffs.$inferSelect | undefined, now = new Date()) =>
  h
    ? {
        id: h.id,
        reason: h.reason,
        note: h.note,
        status: h.status,
        assignedAdminId: h.assignedAdminId,
        assignedAt: h.assignedAt,
        createdAt: h.createdAt,
        firstResponseAt: h.firstResponseAt,
        resolvedAt: h.resolvedAt,
        /** The response timer: until the first staff reply, or still running. */
        waitingSeconds: Math.round(((h.firstResponseAt ?? (h.status === 'resolved' ? h.resolvedAt : null) ?? now).getTime() - h.createdAt.getTime()) / 1000),
      }
    : null;

export async function listConversations(query: z.infer<typeof conversationsQuery>) {
  const conditions: SQL[] = [];
  if (query.app) conditions.push(eq(assistantConversations.app, query.app));
  if (query.status) conditions.push(eq(assistantConversations.status, query.status));
  if (query.handoff)
    conditions.push(
      sql`exists (select 1 from ${assistantHandoffs} where ${assistantHandoffs.conversationId} = ${assistantConversations.id} and ${assistantHandoffs.status} = ${query.handoff})`,
    );
  if (query.q) {
    const term = `%${query.q}%`;
    conditions.push(or(like(users.firstName, term), like(users.lastName, term), like(users.email, term))!);
  }
  const where = conditions.length ? and(...conditions) : undefined;
  const rows = await db
    .select({ c: assistantConversations, firstName: users.firstName, lastName: users.lastName, email: users.email })
    .from(assistantConversations)
    .innerJoin(users, eq(users.id, assistantConversations.userId))
    .where(where)
    .orderBy(desc(assistantConversations.lastMessageAt))
    .limit(query.limit)
    .offset(query.offset);
  const [total] = await db
    .select({ n: count() })
    .from(assistantConversations)
    .innerJoin(users, eq(users.id, assistantConversations.userId))
    .where(where);
  const items = await Promise.all(
    rows.map(async (r) => {
      const [last] = await db
        .select()
        .from(assistantMessages)
        .where(eq(assistantMessages.conversationId, r.c.id))
        .orderBy(desc(assistantMessages.createdAt))
        .limit(1);
      const [handoff] = await latestHandoff(r.c.id);
      return {
        ...serializeConversation(r.c),
        user: { id: r.c.userId, name: `${r.firstName} ${r.lastName}`.trim(), email: r.email },
        assignedAdminId: r.c.assignedAdminId,
        tokensUsed: r.c.tokensUsed,
        lastMessage: last ? { role: last.role, kind: last.kind, body: last.body.slice(0, 160), createdAt: last.createdAt } : null,
        handoff: serializeHandoff(handoff),
      };
    }),
  );
  return { items, total: total?.n ?? 0, limit: query.limit, offset: query.offset };
}

async function findConversation(id: string) {
  const [row] = await db.select().from(assistantConversations).where(eq(assistantConversations.id, id));
  if (!row) throw notFound('Conversation');
  return row;
}

/** The transcript with the user's account status and every handoff, for the person taking over. */
export async function getConversation(id: string) {
  const conversation = await findConversation(id);
  const [user] = await db
    .select({ id: users.id, firstName: users.firstName, lastName: users.lastName, email: users.email, phoneNumber: users.phoneNumber, country: users.country })
    .from(users)
    .where(eq(users.id, conversation.userId));
  const [messages, handoffs, account, appointments] = await Promise.all([
    listMessages(id, 500),
    db.select().from(assistantHandoffs).where(eq(assistantHandoffs.conversationId, id)).orderBy(desc(assistantHandoffs.createdAt)),
    getMyAccountStatus(conversation.userId),
    getMyAppointments(conversation.userId),
  ]);
  return {
    conversation: { ...serializeConversation(conversation), assignedAdminId: conversation.assignedAdminId, tokensUsed: conversation.tokensUsed },
    user: user ? { ...user, name: `${user.firstName} ${user.lastName}`.trim() } : null,
    accountStatus: account,
    appointments: appointments.appointments,
    handoffs: handoffs.map((h) => serializeHandoff(h)),
    messages: messages.map(serializeMessage),
  };
}

/** A person takes over: the assistant stops answering in this conversation. */
export async function takeOver(adminId: string, id: string) {
  const conversation = await findConversation(id);
  const now = new Date();
  await db.update(assistantConversations).set({ mode: 'staff', assignedAdminId: adminId, status: 'handoff' }).where(eq(assistantConversations.id, id));
  await db
    .update(assistantHandoffs)
    .set({ status: 'assigned', assignedAdminId: adminId, assignedAt: now })
    .where(and(eq(assistantHandoffs.conversationId, conversation.id), eq(assistantHandoffs.status, 'open')));
  return getConversation(id);
}

/** Hand the conversation back to the assistant. */
export async function release(id: string) {
  await findConversation(id);
  await db.update(assistantConversations).set({ mode: 'ai', status: 'open' }).where(eq(assistantConversations.id, id));
  return getConversation(id);
}

export const staffReplySchema = z.object({ body: z.string().trim().min(1).max(4000) }).strict();

/** A staff reply, shown to the user in the same thread, labelled as staff. */
export async function staffReply(adminId: string, id: string, body: string) {
  const conversation = await findConversation(id);
  const message = await addMessage({ conversationId: id, role: 'staff', body, staffAdminId: adminId });
  const now = new Date();
  await db
    .update(assistantHandoffs)
    .set({ firstResponseAt: now })
    .where(and(eq(assistantHandoffs.conversationId, id), inArray(assistantHandoffs.status, ['open', 'assigned']), sql`${assistantHandoffs.firstResponseAt} IS NULL`));
  await db
    .update(assistantHandoffs)
    .set({ status: 'assigned', assignedAdminId: adminId, assignedAt: now })
    .where(and(eq(assistantHandoffs.conversationId, id), eq(assistantHandoffs.status, 'open')));
  await db.update(assistantConversations).set({ mode: 'staff', assignedAdminId: adminId }).where(eq(assistantConversations.id, id));
  emitToUser(conversation.userId, message, conversation.app);
  // The person isn't waiting in the chat for this: tell their phone.
  await pushAssistantMessage(conversation.userId, conversation.app, { id: message.id, conversationId: id, role: 'staff', body });
  return serializeMessage(message);
}

export const assignSchema = z.object({ adminId: z.string().min(1).max(36).optional() }).strict();

export async function assignHandoff(actingAdminId: string, handoffId: string, adminId?: string) {
  const [handoff] = await db.select().from(assistantHandoffs).where(eq(assistantHandoffs.id, handoffId));
  if (!handoff) throw notFound('Handoff');
  if (handoff.status === 'resolved') throw conflict('HANDOFF_RESOLVED', 'This handoff is already resolved');
  const assignee = adminId ?? actingAdminId;
  const [admin] = await db.select({ id: admins.id }).from(admins).where(eq(admins.id, assignee));
  if (!admin) throw notFound('Admin');
  await db.update(assistantHandoffs).set({ status: 'assigned', assignedAdminId: assignee, assignedAt: new Date() }).where(eq(assistantHandoffs.id, handoffId));
  await db.update(assistantConversations).set({ assignedAdminId: assignee }).where(eq(assistantConversations.id, handoff.conversationId));
  return getConversation(handoff.conversationId);
}

export async function resolveHandoff(handoffId: string) {
  const [handoff] = await db.select().from(assistantHandoffs).where(eq(assistantHandoffs.id, handoffId));
  if (!handoff) throw notFound('Handoff');
  await db.update(assistantHandoffs).set({ status: 'resolved', resolvedAt: new Date() }).where(eq(assistantHandoffs.id, handoffId));
  await db.update(assistantConversations).set({ status: 'open', mode: 'ai' }).where(eq(assistantConversations.id, handoff.conversationId));
  return getConversation(handoff.conversationId);
}

// ─── Feedback reports ────────────────────────────────────────────────────────

export const feedbackQuery = z.object({
  app: z.enum(ASSISTANT_APPS).optional(),
  source: z.enum(FEEDBACK_SOURCES).optional(),
  reason: z.enum(FEEDBACK_REASONS).optional(),
  status: z.enum(['submitted', 'dismissed']).default('submitted'),
  q: z.string().trim().max(200).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  limit: z.coerce.number().int().min(1).max(5000).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
type FeedbackQuery = z.infer<typeof feedbackQuery>;

function feedbackWhere(q: FeedbackQuery) {
  const c: SQL[] = [eq(assistantFeedbackReports.status, q.status)];
  if (q.app) c.push(eq(assistantFeedbackReports.app, q.app));
  if (q.source) c.push(eq(assistantFeedbackReports.source, q.source));
  if (q.reason) c.push(sql`JSON_CONTAINS(${assistantFeedbackReports.reasons}, JSON_QUOTE(${q.reason}))`);
  if (q.q) c.push(like(assistantFeedbackReports.comment, `%${q.q}%`));
  if (q.from) c.push(gte(assistantFeedbackReports.createdAt, new Date(`${q.from}T00:00:00Z`)));
  if (q.to) c.push(lte(assistantFeedbackReports.createdAt, new Date(`${q.to}T23:59:59.999Z`)));
  return and(...c);
}

export async function listFeedback(q: FeedbackQuery) {
  const where = feedbackWhere(q);
  const rows = await db
    .select({ f: assistantFeedbackReports, firstName: users.firstName, lastName: users.lastName, email: users.email })
    .from(assistantFeedbackReports)
    .leftJoin(users, eq(users.id, assistantFeedbackReports.userId))
    .where(where)
    .orderBy(desc(assistantFeedbackReports.createdAt))
    .limit(q.limit)
    .offset(q.offset);
  const [total] = await db.select({ n: count() }).from(assistantFeedbackReports).where(where);
  return {
    items: rows.map((r) => ({
      id: r.f.id,
      app: r.f.app,
      source: r.f.source,
      status: r.f.status,
      reasons: r.f.reasons ?? [],
      comment: r.f.comment,
      contactConsent: r.f.contactConsent,
      createdAt: r.f.createdAt,
      // Contact details only when they agreed to be contacted.
      user: r.f.userId
        ? { id: r.f.userId, name: `${r.firstName ?? ''} ${r.lastName ?? ''}`.trim(), email: r.f.contactConsent ? r.email : null }
        : null,
    })),
    total: total?.n ?? 0,
    limit: q.limit,
    offset: q.offset,
  };
}

/** How often each reason was chosen, plus how many dismissed the prompt. */
export async function feedbackSummary(q: FeedbackQuery) {
  const rows = await db
    .select({ reasons: assistantFeedbackReports.reasons })
    .from(assistantFeedbackReports)
    .where(feedbackWhere({ ...q, status: 'submitted', reason: undefined }));
  const reasons = Object.fromEntries(FEEDBACK_REASONS.map((r) => [r, 0])) as Record<string, number>;
  for (const row of rows) for (const r of row.reasons ?? []) reasons[r] = (reasons[r] ?? 0) + 1;
  const [dismissed] = await db
    .select({ n: count() })
    .from(assistantFeedbackReports)
    .where(feedbackWhere({ ...q, status: 'dismissed', reason: undefined, q: undefined }));
  return { submitted: rows.length, dismissed: dismissed?.n ?? 0, reasons };
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
  // Quote, and stop spreadsheet formulas.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
};

export async function exportFeedbackCsv(q: FeedbackQuery) {
  const { items } = await listFeedback({ ...q, limit: 5000, offset: 0 });
  const header = ['created_at', 'app', 'source', 'reasons', 'comment', 'contact_consent', 'name', 'email'];
  const lines = items.map((i) =>
    [i.createdAt, i.app, i.source, i.reasons.join('; '), i.comment, i.contactConsent ? 'yes' : 'no', i.user?.name, i.user?.email]
      .map(csvCell)
      .join(','),
  );
  return [header.join(','), ...lines].join('\n');
}

// ─── Outreach, sales and cost ────────────────────────────────────────────────

export const dashboardQuery = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) });

export async function dashboard(days: number, now = new Date()) {
  const since = new Date(now.getTime() - days * 24 * 3_600_000);
  await reconcileOfferPurchases(now);
  const [outreach, sales, usage, spend, optOuts, handoffs] = await Promise.all([
    outreachTotals(since),
    salesTotals(since),
    usageByFeature(since),
    monthlySpendUsd(now),
    db
      .select({ source: assistantConsentFlags.source, n: count() })
      .from(assistantConsentFlags)
      .where(and(eq(assistantConsentFlags.kind, 'outreach'), eq(assistantConsentFlags.granted, false), gte(assistantConsentFlags.createdAt, since)))
      .groupBy(assistantConsentFlags.source),
    db
      .select({ reason: assistantHandoffs.reason, n: count() })
      .from(assistantHandoffs)
      .where(gte(assistantHandoffs.createdAt, since))
      .groupBy(assistantHandoffs.reason),
  ]);
  const by = <T extends { n: number }>(rows: T[], key: (r: T) => string) =>
    rows.reduce<Record<string, number>>((acc, r) => ((acc[key(r)] = (acc[key(r)] ?? 0) + r.n), acc), {});
  return {
    since,
    outreach: {
      rows: outreach,
      sent: outreach.reduce((s, r) => s + r.n, 0),
      replied: outreach.filter((r) => r.status === 'replied').reduce((s, r) => s + r.n, 0),
      byChannel: by(outreach, (r) => r.channel),
      byApp: by(outreach, (r) => r.app),
    },
    optOuts: by(optOuts, (r) => r.source),
    complaints: handoffs.find((h) => h.reason === 'complaint')?.n ?? 0,
    handoffs: by(handoffs, (r) => r.reason),
    sales: { rows: sales, byEvent: by(sales, (r) => r.event), byOffer: by(sales, (r) => `${r.offerKey}:${r.event}`) },
    cost: {
      monthToDateUsd: Number(spend.toFixed(4)),
      monthlyCapUsd: env.ASSISTANT_MONTHLY_SPEND_CAP_USD,
      capReached: spend >= env.ASSISTANT_MONTHLY_SPEND_CAP_USD,
      monthStart: startOfMonthUtc(now),
      byFeature: usage,
    },
  };
}
