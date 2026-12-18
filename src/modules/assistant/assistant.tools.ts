import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/client.js';
import { appointments, FEEDBACK_REASONS, payments, users, type AssistantApp } from '../../db/schema/index.js';
import { citationOf, searchKnowledge } from './assistant.knowledge.js';
import { NAVIGATION, navigationFor } from './assistant.navigation.js';
import type { ProviderTool } from './assistant.provider.js';
import { requestHandoff, submitFeedback } from './assistant.service.js';
import type { AssistantCitation } from '../../db/schema/index.js';

/**
 * The only things the model can do. Every tool acts for the signed-in user,
 * whose id comes from the access token in `ToolContext`, never from the model:
 * no tool takes a user id, so the model cannot ask about anyone else.
 * Nothing clinical is ever returned (no symptoms, complaints or results).
 */

export interface ToolContext {
  userId: string;
  app: AssistantApp;
  conversation: Parameters<typeof requestHandoff>[0];
  /** Filled in as tools run: articles the answer used, and whether personal data was read. */
  citations: AssistantCitation[];
  usedAccountData: boolean;
  handedOff: boolean;
}

const noInput = { type: 'object' as const, properties: {}, required: [] as string[], additionalProperties: false as const };

export const TOOL_DEFINITIONS: ProviderTool[] = [
  {
    name: 'search_knowledge_base',
    description:
      'Search the published app help articles (booking, payments, refunds, account, results, prescriptions, chat and video). Use this before answering any how-to or policy question. Returns article titles and text.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'What the user wants to know, in a few words.' } },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_navigation_for',
    description: 'Where something is in this app and how to get there, e.g. "appointments", "prescriptions", "profile", "kick counter".',
    inputSchema: {
      type: 'object',
      properties: { topic: { type: 'string', description: 'The screen or feature the user is looking for.' } },
      required: ['topic'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_my_account_status',
    description:
      "The signed-in user's own account: whether it is verified and active, wallet balance and their recent payments with status. Use for login, payment and refund problems.",
    inputSchema: noInput,
  },
  {
    name: 'get_my_appointments',
    description: "The signed-in user's own recent appointments: time, status, paid or not, and doctor name. Use for missing or unpaid appointments.",
    inputSchema: noInput,
  },
  {
    name: 'request_human_handoff',
    description: 'Ask a person from the support team to join this chat. Use when you cannot solve the problem, the user asks for a person, or the user is upset.',
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string', enum: ['unresolved', 'user_request', 'distress', 'complaint'] },
        note: { type: 'string', description: 'One sentence for the support team about the problem.' },
      },
      required: ['reason', 'note'],
      additionalProperties: false,
    },
  },
  {
    name: 'submit_feedback_report',
    description: 'Send the user\'s feedback about the app to the team, when they want to report something that is hard to use or missing.',
    inputSchema: {
      type: 'object',
      properties: {
        reasons: { type: 'array', items: { type: 'string', enum: [...FEEDBACK_REASONS] } },
        comment: { type: 'string', description: "The user's feedback in their own words." },
      },
      required: ['reasons', 'comment'],
      additionalProperties: false,
    },
  },
];

const searchInput = z.object({ query: z.string().min(1).max(300) }).strict();
const navInput = z.object({ topic: z.string().min(1).max(100) }).strict();
const handoffInput = z.object({ reason: z.enum(['unresolved', 'user_request', 'distress', 'complaint']), note: z.string().max(500) }).strict();
const feedbackInput = z.object({ reasons: z.array(z.enum(FEEDBACK_REASONS)).min(1).max(8), comment: z.string().max(2000) }).strict();
const empty = z.object({}).strict();

export async function getMyAccountStatus(userId: string) {
  const [user] = await db
    .select({
      registrationStatus: users.registrationStatus,
      emailVerifiedAt: users.emailVerifiedAt,
      accountStatus: users.accountStatus,
      walletBalance: users.walletBalance,
      currency: users.currency,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, userId));
  if (!user) return { found: false };
  const recentPayments = await db
    .select({
      reference: payments.reference,
      purpose: payments.purpose,
      status: payments.status,
      amount: payments.amount,
      currency: payments.currency,
      method: payments.method,
      failureReason: payments.failureReason,
      createdAt: payments.createdAt,
      paidAt: payments.paidAt,
    })
    .from(payments)
    .where(eq(payments.userId, userId))
    .orderBy(desc(payments.createdAt))
    .limit(5);
  return {
    found: true,
    verified: user.registrationStatus === 'active',
    emailVerified: Boolean(user.emailVerifiedAt),
    suspended: Boolean(user.accountStatus && /suspend|disable|block/i.test(user.accountStatus)),
    walletBalance: user.walletBalance,
    currency: user.currency,
    memberSince: user.createdAt,
    recentPayments,
  };
}

export async function getMyAppointments(userId: string) {
  const rows = await db
    .select({
      id: appointments.id,
      status: appointments.status,
      isPaid: appointments.isPaid,
      startTime: appointments.startTime,
      timeZone: appointments.timeZone,
      packageLabel: appointments.packageLabel,
      doctorFirstName: users.firstName,
      doctorLastName: users.lastName,
    })
    .from(appointments)
    .leftJoin(users, eq(users.id, appointments.doctorId))
    .where(eq(appointments.userId, userId))
    .orderBy(desc(appointments.startTime))
    .limit(5);
  return {
    appointments: rows.map((r) => ({
      id: r.id,
      status: r.status,
      paid: r.isPaid,
      startTime: r.startTime,
      timeZone: r.timeZone,
      type: r.packageLabel,
      doctor: r.doctorFirstName ? `Dr ${r.doctorFirstName} ${r.doctorLastName ?? ''}`.trim() : null,
    })),
  };
}

/** Runs one tool call for the signed-in user. Bad input is reported back to the model, never thrown. */
export async function runTool(name: string, rawInput: unknown, ctx: ToolContext): Promise<{ content: string; isError?: boolean }> {
  try {
    switch (name) {
      case 'search_knowledge_base': {
        const { query } = searchInput.parse(rawInput);
        const hits = await searchKnowledge(ctx.app, query);
        for (const h of hits) if (!ctx.citations.some((c) => c.articleId === h.article.id)) ctx.citations.push(citationOf(h.article));
        return {
          content: JSON.stringify(
            hits.length ? hits.map((h) => ({ title: h.article.title, text: h.article.body })) : { result: 'No article matches.' },
          ),
        };
      }
      case 'get_navigation_for': {
        const { topic } = navInput.parse(rawInput);
        const nav = navigationFor(ctx.app, topic);
        return {
          content: JSON.stringify(
            nav ? { title: nav.title, steps: nav.steps } : { result: 'Unknown screen.', knownScreens: NAVIGATION[ctx.app].map((t) => t.title) },
          ),
        };
      }
      case 'get_my_account_status':
        empty.parse(rawInput ?? {});
        ctx.usedAccountData = true;
        return { content: JSON.stringify(await getMyAccountStatus(ctx.userId)) };
      case 'get_my_appointments':
        empty.parse(rawInput ?? {});
        ctx.usedAccountData = true;
        return { content: JSON.stringify(await getMyAppointments(ctx.userId)) };
      case 'request_human_handoff': {
        const { reason, note } = handoffInput.parse(rawInput);
        await requestHandoff(ctx.conversation, reason, note);
        ctx.handedOff = true;
        return { content: JSON.stringify({ result: 'A person from the support team will reply in this chat.' }) };
      }
      case 'submit_feedback_report': {
        const { reasons, comment } = feedbackInput.parse(rawInput);
        await submitFeedback(ctx.userId, { app: ctx.app, source: 'assistant', reasons, comment, contactConsent: false });
        return { content: JSON.stringify({ result: 'Feedback sent to the team.' }) };
      }
      default:
        return { content: `Unknown tool ${name}`, isError: true };
    }
  } catch (err) {
    return { content: err instanceof z.ZodError ? 'Invalid input for this tool.' : 'This tool failed.', isError: true };
  }
}
