import { and, count, eq, gte, sql, sum } from 'drizzle-orm';
import { env } from '../../config/env.js';
import { db } from '../../db/client.js';
import {
  assistantConversations,
  assistantMessages,
  assistantTokenUsage,
  type AssistantApp,
  type AssistantFeature,
} from '../../db/schema/index.js';
import { newId } from '../../lib/ids.js';
import { costOf, type ProviderUsage } from './assistant.provider.js';
import { notifySpendCap } from './assistant.notify.js';

/**
 * Time rules (quiet hours, the daily message limit) follow each person's own
 * clock: the IANA zone their app sends in X-Timezone. When it is unknown the
 * daily limit counts UTC days.
 */
export const FALLBACK_TIME_ZONE = 'UTC';

/** A valid IANA time zone name, or null. */
export function assistantTimeZone(value: string | null | undefined): string | null {
  if (!value || value.length > 64) return null;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: value });
    return value;
  } catch {
    return null;
  }
}

function partsIn(at: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute'), second: get('second') };
}

/** Hour and minute on the person's clock for a moment. */
export function clockIn(at: Date, timeZone: string): { hour: number; minute: number } {
  const { hour, minute } = partsIn(at, timeZone);
  return { hour, minute };
}

/** Start of the calendar day containing `at` in that zone, as a UTC instant. */
export function startOfDayIn(at: Date, timeZone: string): Date {
  const p = partsIn(at, timeZone);
  const offsetMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - (at.getTime() - at.getUTCMilliseconds());
  return new Date(Date.UTC(p.year, p.month - 1, p.day) - offsetMs);
}

export const startOfMonthUtc = (at: Date) => new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));

/** Model spend so far this calendar month (UTC), in USD. */
export async function monthlySpendUsd(now = new Date()): Promise<number> {
  const [row] = await db
    .select({ total: sum(assistantTokenUsage.costUsd) })
    .from(assistantTokenUsage)
    .where(gte(assistantTokenUsage.createdAt, startOfMonthUtc(now)));
  return Number(row?.total ?? 0);
}

export async function spendCapReached(now = new Date()) {
  const spent = await monthlySpendUsd(now);
  if (spent < env.ASSISTANT_MONTHLY_SPEND_CAP_USD) return false;
  notifySpendCap(spent, now);
  return true;
}

/** Messages this user sent the assistant today (their own day), across apps. */
export async function messagesToday(userId: string, now = new Date(), timeZone: string | null = null): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(assistantMessages)
    .innerJoin(assistantConversations, eq(assistantConversations.id, assistantMessages.conversationId))
    .where(
      and(
        eq(assistantConversations.userId, userId),
        eq(assistantMessages.role, 'user'),
        gte(assistantMessages.createdAt, startOfDayIn(now, timeZone ?? FALLBACK_TIME_ZONE)),
      ),
    );
  return row?.n ?? 0;
}

/** Records one model call against its conversation, user and feature. */
export async function recordUsage(input: {
  conversationId: string | null;
  userId: string | null;
  app: AssistantApp;
  feature: AssistantFeature;
  provider: string;
  model: string;
  usage: ProviderUsage;
}) {
  const { usage } = input;
  const cost = costOf(usage);
  await db.insert(assistantTokenUsage).values({
    id: newId(),
    conversationId: input.conversationId,
    userId: input.userId,
    app: input.app,
    feature: input.feature,
    provider: input.provider,
    model: input.model,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    costUsd: Number(cost.toFixed(6)),
  });
  if (input.conversationId) {
    const tokens = usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
    await db
      .update(assistantConversations)
      .set({ tokensUsed: sql`${assistantConversations.tokensUsed} + ${tokens}` })
      .where(eq(assistantConversations.id, input.conversationId));
  }
  return cost;
}

/** Spend and calls per feature since a date, for the admin cost view. */
export async function usageByFeature(since: Date) {
  const rows = await db
    .select({
      feature: assistantTokenUsage.feature,
      app: assistantTokenUsage.app,
      calls: count(),
      inputTokens: sum(assistantTokenUsage.inputTokens),
      outputTokens: sum(assistantTokenUsage.outputTokens),
      costUsd: sum(assistantTokenUsage.costUsd),
      conversations: sql<number>`count(distinct ${assistantTokenUsage.conversationId})`,
    })
    .from(assistantTokenUsage)
    .where(gte(assistantTokenUsage.createdAt, since))
    .groupBy(assistantTokenUsage.feature, assistantTokenUsage.app);
  return rows.map((r) => {
    const cost = Number(r.costUsd ?? 0);
    const conversations = Number(r.conversations ?? 0);
    return {
      feature: r.feature,
      app: r.app,
      calls: r.calls,
      inputTokens: Number(r.inputTokens ?? 0),
      outputTokens: Number(r.outputTokens ?? 0),
      costUsd: Number(cost.toFixed(6)),
      costPerConversationUsd: conversations ? Number((cost / conversations).toFixed(6)) : 0,
    };
  });
}
