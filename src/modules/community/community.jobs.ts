import { and, eq, inArray, lt, notExists, or, sql, type SQL } from 'drizzle-orm';
import { db } from '../../db/client.js';
import {
  appSettings,
  communityAuditLog,
  communityEscalations,
  communityModerationActions,
  communityNotices,
  communityPosts,
  communityReplies,
  communityReports,
  communitySessionQuestions,
  communityVotes,
} from '../../db/schema/index.js';
import { COMMUNITY_CONFIG } from './community.config.js';
import { COMMUNITY_FLAGS_KEY } from './community.flags.js';

/**
 * Deletes what is past the retention periods in the config, in batches.
 * Anything with an open report or escalation is kept until that is closed.
 */

const BATCH = 500;
const daysAgo = (days: number, now: Date) => new Date(now.getTime() - days * 86_400_000);

const nothingOpen = (type: 'post' | 'reply', id: SQL) =>
  and(
    notExists(db.select({ x: sql`1` }).from(communityReports).where(and(eq(communityReports.targetType, type), sql`${communityReports.targetId} = ${id}`, eq(communityReports.status, 'open')))),
    notExists(db.select({ x: sql`1` }).from(communityEscalations).where(and(eq(communityEscalations.targetType, type), sql`${communityEscalations.targetId} = ${id}`, eq(communityEscalations.status, 'open')))),
  )!;

async function deletePosts(ids: string[]) {
  if (!ids.length) return;
  await db.transaction(async (tx) => {
    const replies = await tx.select({ id: communityReplies.id }).from(communityReplies).where(inArray(communityReplies.postId, ids));
    const replyIds = replies.map((r) => r.id);
    await tx.delete(communityVotes).where(and(eq(communityVotes.targetType, 'post'), inArray(communityVotes.targetId, ids)));
    if (replyIds.length) await tx.delete(communityVotes).where(and(eq(communityVotes.targetType, 'reply'), inArray(communityVotes.targetId, replyIds)));
    // Replies, polls and reactions go with the post.
    await tx.delete(communityPosts).where(inArray(communityPosts.id, ids));
  });
}

export async function purgeExpiredCommunityData(now = new Date()) {
  // Never switched on here, so there is nothing to delete (and perhaps no tables yet).
  const [setUp] = await db.select({ key: appSettings.key }).from(appSettings).where(eq(appSettings.key, COMMUNITY_FLAGS_KEY));
  if (!setUp) return {};
  const keep = COMMUNITY_CONFIG.retentionDays;
  const deletedBefore = daysAgo(keep.deletedContent, now);

  const posts = await db
    .select({ id: communityPosts.id })
    .from(communityPosts)
    .where(
      and(
        or(and(eq(communityPosts.status, 'deleted'), lt(communityPosts.deletedAt, deletedBefore)), lt(communityPosts.lastActivityAt, daysAgo(keep.posts, now))),
        nothingOpen('post', sql`${communityPosts.id}`),
        // A thread with a reply still under review stays until that is decided.
        notExists(
          db
            .select({ x: sql`1` })
            .from(communityReplies)
            .innerJoin(communityReports, and(eq(communityReports.targetType, 'reply'), eq(communityReports.targetId, communityReplies.id), eq(communityReports.status, 'open')))
            .where(sql`${communityReplies.postId} = ${communityPosts.id}`),
        ),
      ),
    )
    .limit(BATCH);
  await deletePosts(posts.map((p) => p.id));

  // A deleted reply loses its text; the empty row keeps the place of the replies under it.
  const replies = await db
    .select({ id: communityReplies.id })
    .from(communityReplies)
    .where(and(eq(communityReplies.status, 'deleted'), lt(communityReplies.deletedAt, deletedBefore), sql`${communityReplies.body} <> ''`, nothingOpen('reply', sql`${communityReplies.id}`)))
    .limit(BATCH);
  if (replies.length) await db.update(communityReplies).set({ body: '' }).where(inArray(communityReplies.id, replies.map((r) => r.id)));

  const [questions, reports, actions, audit, notices] = [
    await db.delete(communitySessionQuestions).where(lt(communitySessionQuestions.createdAt, daysAgo(keep.posts, now))).limit(BATCH),
    await db.delete(communityReports).where(and(eq(communityReports.status, 'resolved'), lt(communityReports.resolvedAt, daysAgo(keep.reports, now)))).limit(BATCH),
    await db.delete(communityModerationActions).where(lt(communityModerationActions.createdAt, daysAgo(keep.moderationActions, now))).limit(BATCH),
    await db.delete(communityAuditLog).where(lt(communityAuditLog.createdAt, daysAgo(keep.moderationActions, now))).limit(BATCH),
    await db.delete(communityNotices).where(lt(communityNotices.createdAt, daysAgo(keep.notices, now))).limit(BATCH),
  ].map((r) => r[0].affectedRows);
  return { posts: posts.length, replies: replies.length, questions, reports, actions, audit, notices };
}
