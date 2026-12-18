import { and, eq } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import { db } from '../../db/client.js';
import {
  communityGroups,
  communityPosts,
  communityReplies,
  communityReports,
  communitySessionQuestions,
  type CommunityReportReason,
  type CommunityTargetType,
} from '../../db/schema/index.js';
import { conflict, notFound } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { clockIn } from '../assistant/assistant.budget.js';
import { assertMayReport, ensureProfile, hiddenUserIds, readableGroup, userIdForMember } from './community.access.js';
import { COMMUNITY_CONFIG } from './community.config.js';
import { alertModerators } from './community.notify.js';
import type { ScreeningResult } from './community.screening.js';

/** Reports from members and from the screening, all in one queue. */

const URGENT_REASONS = new Set<string>(['threat', 'emergency', 'minor', 'self_harm']);
const STEP_MS = 5 * 60_000;

const inDutyHours = (at: Date) => {
  const { timeZone, startHour, endHour } = COMMUNITY_CONFIG.dutyHours;
  const { hour } = clockIn(at, timeZone);
  return hour >= startHour && hour < endHour;
};

/** When a moderator must have looked: urgent items count duty hours only, the rest every hour. */
export function reviewDueAt(urgent: boolean, from = new Date()): Date {
  const { urgentDutyHours, otherHours } = COMMUNITY_CONFIG.responseTimes;
  if (!urgent) return new Date(from.getTime() + otherHours * 3_600_000);
  let left = urgentDutyHours * 3_600_000;
  let at = from.getTime();
  const latest = from.getTime() + 14 * 86_400_000;
  while (left > 0 && at < latest) {
    if (inDutyHours(new Date(at))) left -= STEP_MS;
    at += STEP_MS;
  }
  return new Date(at);
}

/** The screening found something: puts it in the queue, in the same transaction as the post. */
export async function reportFromScreening(
  tx: Tx,
  input: { targetType: CommunityTargetType; targetId: string; targetUserId: string; groupId: string; result: ScreeningResult },
) {
  const { result, ...target } = input;
  if (!result.flags.length) return;
  const dueAt = reviewDueAt(result.isUrgent);
  await tx.insert(communityReports).values(
    result.flags.map((reason) => ({ id: newId(), source: 'system' as const, ...target, reason, isUrgent: result.isUrgent, dueAt })),
  );
}

/** Emails the moderators on duty when the screening found something urgent. Call after the transaction. */
export async function alertIfUrgent(result: ScreeningResult, groupId: string, targetId: string) {
  if (!result.isUrgent) return;
  const [group] = await db.select({ name: communityGroups.name }).from(communityGroups).where(eq(communityGroups.id, groupId));
  const reason = ['threat', 'minor', 'emergency'].find((f) => result.flags.includes(f)) ?? 'emergency';
  alertModerators({ reason, groupName: group?.name ?? 'Community', targetId });
}

async function reportable(userId: string, type: 'post' | 'reply' | 'user' | 'question', id: string) {
  if (type === 'user') {
    const targetUserId = await userIdForMember(id);
    return { targetId: targetUserId, targetUserId, groupId: null };
  }
  // Questions are only public once approved, and are then read through their session.
  if (type === 'question') {
    const [q] = await db.select().from(communitySessionQuestions).where(eq(communitySessionQuestions.id, id));
    if (!q || q.status !== 'approved') throw notFound('Question');
    const [post] = await db.select({ groupId: communityPosts.groupId }).from(communityPosts).where(eq(communityPosts.sessionId, q.sessionId));
    if (!post) throw notFound('Question');
    await readableGroup(userId, post.groupId);
    return { targetId: id, targetUserId: q.userId, groupId: post.groupId };
  }
  const [row] =
    type === 'post'
      ? await db
          .select({ userId: communityPosts.authorUserId, groupId: communityPosts.groupId, status: communityPosts.status })
          .from(communityPosts)
          .where(eq(communityPosts.id, id))
      : await db
          .select({ userId: communityReplies.authorUserId, groupId: communityPosts.groupId, status: communityReplies.status })
          .from(communityReplies)
          .innerJoin(communityPosts, eq(communityPosts.id, communityReplies.postId))
          .where(eq(communityReplies.id, id));
  if (!row || row.status !== 'visible' || (row.userId && (await hiddenUserIds(userId)).has(row.userId))) throw notFound(type === 'post' ? 'Post' : 'Reply');
  await readableGroup(userId, row.groupId);
  return { targetId: id, targetUserId: row.userId, groupId: row.groupId };
}

/** One open report per person per item: reporting again returns the first one. */
export async function report(
  userId: string,
  input: { targetType: 'post' | 'reply' | 'user' | 'question'; targetId: string; reason: CommunityReportReason; note?: string },
) {
  await ensureProfile(userId);
  const target = await reportable(userId, input.targetType, input.targetId);
  if (target.targetUserId === userId) throw conflict('OWN_CONTENT', "You can't report yourself");
  const isUrgent = URGENT_REASONS.has(input.reason);
  const created = await db.transaction(async (tx) => {
    await assertMayReport(tx, userId);
    const [open] = await tx
      .select({ id: communityReports.id })
      .from(communityReports)
      .where(
        and(
          eq(communityReports.reporterUserId, userId),
          eq(communityReports.targetType, input.targetType),
          eq(communityReports.targetId, target.targetId),
          eq(communityReports.status, 'open'),
        ),
      );
    if (open) return false;
    await tx.insert(communityReports).values({
      id: newId(),
      source: 'member',
      reporterUserId: userId,
      targetType: input.targetType,
      targetId: target.targetId,
      targetUserId: target.targetUserId,
      groupId: target.groupId,
      reason: input.reason,
      note: input.note ?? null,
      isUrgent,
      dueAt: reviewDueAt(isUrgent),
    });
    return true;
  });
  if (created && isUrgent) {
    const [group] = target.groupId
      ? await db.select({ name: communityGroups.name }).from(communityGroups).where(eq(communityGroups.id, target.groupId))
      : [];
    alertModerators({ reason: input.reason, groupName: group?.name ?? 'Community', targetId: target.targetId });
  }
  return { reported: true, created };
}
