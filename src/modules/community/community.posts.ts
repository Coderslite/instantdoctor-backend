import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, like, lt, ne, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { db, type Tx } from '../../db/client.js';
import {
  communityGroupMemberships,
  communityGroups,
  communityPollOptions,
  communityPolls,
  communityPollVotes,
  communityPosts,
  communityProfiles,
  communityReactions,
  communityReplies,
  communitySavedPosts,
  communityVotes,
  users,
  type CommunityContentStatus,
  type CommunityPostKind,
} from '../../db/schema/index.js';
import { AppError, conflict, forbidden, notFound, unprocessable } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { page, type Pagination } from '../../lib/pagination.js';
import { assertMayWrite, assertMember, ensureProfile, hiddenUserIds, myPregnancyWeek, readableGroup } from './community.access.js';
import { COMMUNITY_CONFIG } from './community.config.js';
import { getCommunityFlags } from './community.flags.js';
import { attachImages, checkImages, mediaOf, reactionsOf, reactionView } from './community.media.js';
import type { ImageInput } from './community.schemas.js';
import { notifyMembers } from './community.notify.js';
import { alertIfUrgent, reportFromScreening } from './community.reports.js';
import { DEFAULT_EMERGENCY_NUMBER, EMERGENCY_NUMBERS, emergencyMessage } from './community.screening-config.js';
import { hasLink, isEmergencyText, isHealthText, screen, type ScreeningResult } from './community.screening.js';

type Post = typeof communityPosts.$inferSelect;
type Reply = typeof communityReplies.$inferSelect;
export type FeedSort = 'top' | 'newest' | 'active';

// ─── Emergency message ───────────────────────────────────────────────────────

export async function emergencyFor(userId: string) {
  const [user] = await db.select({ country: users.country }).from(users).where(eq(users.id, userId));
  const number = EMERGENCY_NUMBERS[user?.country ?? ''] ?? DEFAULT_EMERGENCY_NUMBER;
  return { number, message: emergencyMessage(number) };
}

/** Checked while she types, before she posts. Nothing is saved. */
export async function checkDraft(userId: string, text: string) {
  return { emergency: isEmergencyText(text) ? await emergencyFor(userId) : null, hasLink: hasLink(text) };
}

/** What the app shows after posting. */
export async function outcome(userId: string, result: ScreeningResult) {
  return { held: result.status === 'held', emergency: result.isEmergency ? await emergencyFor(userId) : null };
}

export function assertPlainText(text: string) {
  if (hasLink(text)) throw unprocessable('LINKS_NOT_ALLOWED', "Links can't be posted here yet. Please remove the link.");
}

// ─── Serializing ─────────────────────────────────────────────────────────────

const STAFF = { kind: 'staff' as const, memberId: null, displayName: 'Mama Cares team', badges: [] as string[], isYou: false };

async function profilesOf(userIds: Array<string | null>) {
  const ids = [...new Set(userIds.filter((v): v is string => Boolean(v)))];
  if (!ids.length) return new Map<string, { memberId: string; displayName: string }>();
  const rows = await db.select().from(communityProfiles).where(inArray(communityProfiles.userId, ids));
  return new Map(rows.map((r) => [r.userId, r]));
}

/** Helpful replies in this group (on other people's posts, with enough votes). Never counts posts. */
async function badgesIn(groupId: string, userIds: Array<string | null>) {
  const ids = [...new Set(userIds.filter((v): v is string => Boolean(v)))];
  const map = new Map<string, string[]>();
  if (!ids.length) return map;
  const rows = await db
    .select({ userId: communityReplies.authorUserId, n: count() })
    .from(communityReplies)
    .innerJoin(communityPosts, eq(communityPosts.id, communityReplies.postId))
    .where(
      and(
        eq(communityPosts.groupId, groupId),
        inArray(communityReplies.authorUserId, ids),
        eq(communityReplies.status, 'visible'),
        sql`${communityReplies.score} >= ${COMMUNITY_CONFIG.badgeMinScore}`,
        or(isNull(communityPosts.authorUserId), ne(communityPosts.authorUserId, communityReplies.authorUserId)),
      ),
    )
    .groupBy(communityReplies.authorUserId);
  for (const r of rows) {
    const earned = COMMUNITY_CONFIG.badges.filter((b) => r.n >= b.helpfulReplies);
    if (earned.length) map.set(r.userId!, [earned[earned.length - 1]!.label]);
  }
  return map;
}

export const doctorName = (d: { firstName: string; lastName: string }) => `Dr. ${[d.firstName, d.lastName].filter(Boolean).join(' ')}`.trim();

async function pollsOf(userId: string, posts: Post[]) {
  const ids = posts.filter((p) => p.kind === 'poll').map((p) => p.id);
  if (!ids.length) return new Map<string, unknown>();
  const polls = await db.select().from(communityPolls).where(inArray(communityPolls.postId, ids));
  const pollIds = polls.map((p) => p.id);
  if (!pollIds.length) return new Map<string, unknown>();
  const [options, votes, mine] = await Promise.all([
    db.select().from(communityPollOptions).where(inArray(communityPollOptions.pollId, pollIds)).orderBy(asc(communityPollOptions.sortOrder)),
    db
      .select({ optionId: communityPollVotes.optionId, n: count() })
      .from(communityPollVotes)
      .where(inArray(communityPollVotes.pollId, pollIds))
      .groupBy(communityPollVotes.optionId),
    db.select().from(communityPollVotes).where(and(inArray(communityPollVotes.pollId, pollIds), eq(communityPollVotes.userId, userId))),
  ]);
  const counts = new Map(votes.map((v) => [v.optionId, v.n]));
  const myVotes = new Map(mine.map((v) => [v.pollId, v.optionId]));
  return new Map(
    polls.map((p) => {
      const isClosed = p.closesAt <= new Date();
      const myOptionId = myVotes.get(p.id) ?? null;
      // Counts are shown once she has voted or the poll is closed, so they don't sway her.
      const showResults = isClosed || Boolean(myOptionId);
      const own = options.filter((o) => o.pollId === p.id);
      return [
        p.postId,
        {
          topic: p.topic,
          closesAt: p.closesAt,
          isClosed,
          myOptionId,
          totalVotes: own.reduce((n, o) => n + (counts.get(o.id) ?? 0), 0),
          options: own.map((o) => ({ id: o.id, label: o.label, votes: showResults ? (counts.get(o.id) ?? 0) : null })),
        },
      ];
    }),
  );
}

const canEdit = (row: { createdAt: Date; status: CommunityContentStatus }, isYou: boolean) =>
  isYou && (row.status === 'visible' || row.status === 'held') && Date.now() - row.createdAt.getTime() < COMMUNITY_CONFIG.editWindowMinutes * 60_000;

/** Kinds a member may reshare: not doctor sessions or team threads. */
const RESHAREABLE: readonly CommunityPostKind[] = ['member', 'poll', 'milestone'];

/** Shown in place of a reshared post she can no longer see. */
const UNAVAILABLE = { available: false as const };

/**
 * The originals of these reshares, as she may see them: visible, in an
 * active public group, from nobody blocked. Missing ones read as
 * unavailable.
 */
async function sharedOf(userId: string, posts: Post[]): Promise<Map<string, object>> {
  const ids = [...new Set(posts.map((p) => p.sharedPostId).filter((id): id is string => Boolean(id)))];
  const out = new Map<string, object>();
  if (!ids.length) return out;
  const hidden = await hiddenUserIds(userId);
  const rows = await db
    .select({ post: communityPosts })
    .from(communityPosts)
    .innerJoin(communityGroups, eq(communityGroups.id, communityPosts.groupId))
    .where(and(inArray(communityPosts.id, ids), eq(communityPosts.status, 'visible'), eq(communityGroups.status, 'active'), eq(communityGroups.visibility, 'public')));
  const seen = rows.map((r) => r.post).filter((p) => !p.authorUserId || !hidden.has(p.authorUserId));
  const views: Array<{ id: string }> = await serializePosts(userId, seen, false);
  for (const view of views) out.set(view.id, view);
  return out;
}

async function serializePosts(userId: string, posts: Post[], withBadges: boolean) {
  const ids = posts.map((p) => p.id);
  if (!ids.length) return [];
  const authorIds = posts.map((p) => p.authorUserId);
  const flags = await getCommunityFlags();
  const [profiles, polls, votes, reactions, groups, badges, media, emoji, saved, shared] = await Promise.all([
    profilesOf(authorIds),
    pollsOf(userId, posts),
    db.select().from(communityVotes).where(and(eq(communityVotes.userId, userId), eq(communityVotes.targetType, 'post'), inArray(communityVotes.targetId, ids))),
    db.select({ postId: communityReactions.postId }).from(communityReactions).where(and(eq(communityReactions.userId, userId), inArray(communityReactions.postId, ids))),
    db
      .select({ id: communityGroups.id, name: communityGroups.name, visibility: communityGroups.visibility })
      .from(communityGroups)
      .where(inArray(communityGroups.id, [...new Set(posts.map((p) => p.groupId))])),
    // Badges belong to one group, so they only show inside it.
    withBadges ? badgesIn(posts[0]!.groupId, authorIds) : new Map<string, string[]>(),
    mediaOf('post', ids, flags),
    reactionsOf(userId, 'post', ids, flags),
    flags.community_sharing
      ? db
          .select({ postId: communitySavedPosts.postId })
          .from(communitySavedPosts)
          .where(and(eq(communitySavedPosts.userId, userId), inArray(communitySavedPosts.postId, ids)))
      : [],
    // Originals never carry a reshare of their own, so this stops here.
    posts.some((p) => p.sharedPostId) ? sharedOf(userId, posts) : new Map<string, object>(),
  ]);
  const savedIds = new Set(saved.map((r) => r.postId));
  const publicGroups = new Set(groups.filter((g) => g.visibility === 'public').map((g) => g.id));
  const myVotes = new Map(votes.map((v) => [v.targetId, v.value]));
  const meToo = new Set(reactions.map((r) => r.postId));
  const groupNames = new Map(groups.map((g) => [g.id, g.name]));
  return posts.map((p) => {
    const isYou = p.authorUserId === userId;
    const profile = p.authorUserId ? profiles.get(p.authorUserId) : undefined;
    return {
      id: p.id,
      groupId: p.groupId,
      groupName: groupNames.get(p.groupId) ?? '',
      kind: p.kind,
      title: p.title,
      body: p.body,
      /** Only the author ever sees anything but `visible`. */
      status: p.status,
      author:
        p.kind === 'staff_thread' || p.kind === 'session'
          ? STAFF
          : {
              kind: 'member' as const,
              memberId: profile?.memberId ?? null,
              displayName: profile?.displayName ?? 'Former member',
              badges: (p.authorUserId && badges.get(p.authorUserId)) || [],
              isYou,
            },
      score: p.score,
      myVote: myVotes.get(p.id) ?? 0,
      meTooCount: p.meTooCount,
      myMeToo: meToo.has(p.id),
      replyCount: p.replyCount,
      isPinned: Boolean(p.pinnedAt),
      milestoneWeek: p.milestoneWeek,
      sessionId: p.sessionId,
      poll: polls.get(p.id) ?? null,
      /** Photos, in order; empty while photos are switched off. */
      images: media.get(p.id) ?? [],
      /** Emoji counts and hers; empty while reactions are switched off. */
      reactions: reactionView(emoji, p.id),
      isEdited: Boolean(p.editedAt),
      canEdit: p.kind === 'member' && canEdit(p, isYou),
      /** In her saved posts. */
      isSaved: savedIds.has(p.id),
      /** Only posts from public groups travel: an invite-only group's posts stay inside it. */
      canReshare:
        flags.community_sharing &&
        p.status === 'visible' &&
        publicGroups.has(p.groupId) &&
        (p.sharedPostId ? shared.has(p.sharedPostId) : RESHAREABLE.includes(p.kind)),
      /** A reshare: the post it shares, or `{ available: false }` once she can't see it. Null on other posts. */
      shared: p.sharedPostId ? (shared.get(p.sharedPostId) ?? UNAVAILABLE) : null,
      createdAt: p.createdAt,
      lastActivityAt: p.lastActivityAt,
    };
  });
}

// ─── Reading ─────────────────────────────────────────────────────────────────

const visibleOrOwn = (userId: string) =>
  or(eq(communityPosts.status, 'visible'), and(eq(communityPosts.authorUserId, userId), inArray(communityPosts.status, ['held', 'hidden'])))!;

const orderFor = (sort: FeedSort): SQL[] =>
  sort === 'top'
    ? [desc(communityPosts.score), desc(communityPosts.createdAt), desc(communityPosts.id)]
    : sort === 'active'
      ? [desc(communityPosts.lastActivityAt), desc(communityPosts.id)]
      : [desc(communityPosts.createdAt), desc(communityPosts.id)];

export type FeedPlace = { from?: string; after?: string };

/** Posts on one side of the post she was reading. It may since have been deleted: its row still marks the place. */
async function placeIn({ from, after }: FeedPlace) {
  const id = after ?? from;
  if (!id) return null;
  const [at] = await db.select({ id: communityPosts.id, createdAt: communityPosts.createdAt }).from(communityPosts).where(eq(communityPosts.id, id));
  if (!at) throw notFound('Post');
  const side = after ? gt : lt;
  const beyond = or(side(communityPosts.createdAt, at.createdAt), and(eq(communityPosts.createdAt, at.createdAt), side(communityPosts.id, at.id)));
  return after
    ? { where: beyond, order: [asc(communityPosts.createdAt), asc(communityPosts.id)] }
    : { where: or(eq(communityPosts.id, at.id), beyond), order: orderFor('newest') };
}

async function notBlocked(userId: string) {
  const hidden = [...(await hiddenUserIds(userId))];
  return hidden.length ? or(isNull(communityPosts.authorUserId), notInArray(communityPosts.authorUserId, hidden)) : undefined;
}

/** One group, pinned first. The same order for everyone: nothing is personalised. */
export async function groupFeed(userId: string, groupId: string, sort: FeedSort, pagination: Pagination, q?: string, at: FeedPlace = {}) {
  await ensureProfile(userId);
  await readableGroup(userId, groupId);
  const place = await placeIn(at);
  const term = q?.replace(/[\\%_]/g, '\\$&');
  const posts = await db
    .select()
    .from(communityPosts)
    .where(
      and(
        eq(communityPosts.groupId, groupId),
        visibleOrOwn(userId),
        await notBlocked(userId),
        place?.where,
        term ? or(like(communityPosts.title, `%${term}%`), like(communityPosts.body, `%${term}%`)) : undefined,
      ),
    )
    .orderBy(...(place?.order ?? [desc(isNotNull(communityPosts.pinnedAt)), ...orderFor(sort)]))
    .limit(pagination.limit)
    .offset(pagination.offset);
  return page(await serializePosts(userId, posts, true), pagination);
}

/** Posts from the groups she has joined, and nowhere else. */
export async function myFeed(userId: string, sort: FeedSort, pagination: Pagination, at: FeedPlace = {}) {
  await ensureProfile(userId);
  const place = await placeIn(at);
  const rows = await db
    .select({ post: communityPosts })
    .from(communityPosts)
    .innerJoin(communityGroups, and(eq(communityGroups.id, communityPosts.groupId), eq(communityGroups.status, 'active')))
    .innerJoin(
      communityGroupMemberships,
      and(eq(communityGroupMemberships.groupId, communityPosts.groupId), eq(communityGroupMemberships.userId, userId), eq(communityGroupMemberships.status, 'active')),
    )
    .where(and(visibleOrOwn(userId), await notBlocked(userId), place?.where))
    .orderBy(...(place?.order ?? orderFor(sort)))
    .limit(pagination.limit)
    .offset(pagination.offset);
  return page(
    await serializePosts(
      userId,
      rows.map((r) => r.post),
      false,
    ),
    pagination,
  );
}

/** A post she may read: in a group she can read, not from someone blocked, and visible (or her own). */
async function readablePost(userId: string, postId: string) {
  const [post] = await db.select().from(communityPosts).where(eq(communityPosts.id, postId));
  const own = post?.authorUserId === userId;
  if (!post || post.status === 'deleted' || (post.status !== 'visible' && !own)) throw notFound('Post');
  const { group, isMember } = await readableGroup(userId, post.groupId);
  if (post.authorUserId && !own && (await hiddenUserIds(userId)).has(post.authorUserId)) throw notFound('Post');
  return { post, group, isMember };
}

export async function getPost(userId: string, postId: string) {
  await ensureProfile(userId);
  const { post, isMember } = await readablePost(userId, postId);
  return {
    ...(await serializePosts(userId, [post], true))[0]!,
    isMember,
    /** Session threads: only the doctor and moderators reply. */
    canReply: isMember && post.status === 'visible' && post.kind !== 'session',
  };
}

/** Replies oldest first, so a reply never comes before the one it answers. The app builds the tree from parentId. */
export async function listReplies(userId: string, postId: string, pagination: Pagination) {
  await ensureProfile(userId);
  const { post } = await readablePost(userId, postId);
  const rows = await db
    .select()
    .from(communityReplies)
    .where(eq(communityReplies.postId, postId))
    .orderBy(asc(communityReplies.createdAt), asc(communityReplies.id))
    .limit(pagination.limit)
    .offset(pagination.offset);
  const nextOffset = rows.length === pagination.limit ? pagination.offset + pagination.limit : null;
  const parents = await db
    .selectDistinct({ id: communityReplies.parentId })
    .from(communityReplies)
    .where(and(eq(communityReplies.postId, postId), isNotNull(communityReplies.parentId), eq(communityReplies.status, 'visible')));
  const answered = new Set(parents.map((p) => p.id));
  const hidden = await hiddenUserIds(userId);
  const authorIds = rows.map((r) => r.authorUserId);
  const ids = rows.map((r) => r.id);
  const doctorIds = rows.flatMap((r) => [r.authorKind === 'doctor' ? r.authorUserId : null, r.onBehalfOfDoctorId]).filter((v): v is string => Boolean(v));
  const flags = await getCommunityFlags();
  const [profiles, badges, votes, doctors, media, emoji] = await Promise.all([
    profilesOf(authorIds),
    badgesIn(post.groupId, authorIds),
    ids.length
      ? db.select().from(communityVotes).where(and(eq(communityVotes.userId, userId), eq(communityVotes.targetType, 'reply'), inArray(communityVotes.targetId, ids)))
      : [],
    doctorIds.length ? db.select({ id: users.id, firstName: users.firstName, lastName: users.lastName }).from(users).where(inArray(users.id, doctorIds)) : [],
    mediaOf('reply', ids, flags),
    reactionsOf(userId, 'reply', ids, flags),
  ]);
  const myVotes = new Map(votes.map((v) => [v.targetId, v.value]));
  const doctorNames = new Map(doctors.map((d) => [d.id, doctorName(d)]));

  const items = rows.flatMap((r) => {
    const isYou = r.authorUserId === userId;
    const blocked = Boolean(r.authorUserId && !isYou && hidden.has(r.authorUserId));
    const placeholder = r.status === 'deleted' ? 'deleted_by_author' : blocked ? 'blocked' : r.status !== 'visible' && !isYou ? 'unavailable' : null;
    // Nothing to keep the place for: leave it out.
    if (placeholder && !answered.has(r.id)) return [];
    return [serializeReply(r, placeholder)];
  });

  function serializeReply(r: Reply, placeholder: string | null) {
    const isYou = r.authorUserId === userId;
    const profile = r.authorUserId ? profiles.get(r.authorUserId) : undefined;
    const doctorId = r.authorKind === 'doctor' ? r.authorUserId : r.onBehalfOfDoctorId;
    return {
      id: r.id,
      parentId: r.parentId,
      depth: r.depth,
      placeholder,
      body: placeholder ? '' : r.body,
      status: r.status,
      author: placeholder
        ? null
        : doctorId
          ? {
              kind: 'doctor' as const,
              memberId: null,
              displayName: doctorNames.get(doctorId) ?? 'Doctor',
              badges: [] as string[],
              isYou: false,
              /** A moderator typed it for the doctor: the app says so. */
              postedByTeam: r.authorKind !== 'doctor',
            }
          : r.authorKind === 'staff'
            ? { ...STAFF, postedByTeam: true }
            : {
                kind: 'member' as const,
                memberId: profile?.memberId ?? null,
                displayName: profile?.displayName ?? 'Former member',
                badges: (r.authorUserId && badges.get(r.authorUserId)) || [],
                isYou,
                postedByTeam: false,
              },
      questionId: r.questionId,
      score: placeholder ? 0 : r.score,
      myVote: myVotes.get(r.id) ?? 0,
      images: placeholder ? [] : (media.get(r.id) ?? []),
      reactions: placeholder ? reactionView(new Map(), r.id) : reactionView(emoji, r.id),
      isPinned: Boolean(r.pinnedAt) && !placeholder,
      isEdited: Boolean(r.editedAt) && !placeholder,
      canEdit: r.authorKind === 'member' && canEdit(r, isYou),
      createdAt: r.createdAt,
    };
  }
  return { items, limit: pagination.limit, offset: pagination.offset, nextOffset };
}

/** Everything she has posted, with what is waiting for review. */
export async function myPosts(userId: string, pagination: Pagination) {
  await ensureProfile(userId);
  const posts = await db
    .select()
    .from(communityPosts)
    .where(and(eq(communityPosts.authorUserId, userId), ne(communityPosts.status, 'deleted')))
    .orderBy(desc(communityPosts.createdAt), desc(communityPosts.id))
    .limit(pagination.limit)
    .offset(pagination.offset);
  return page(await serializePosts(userId, posts, false), pagination);
}

// ─── Writing ─────────────────────────────────────────────────────────────────

/**
 * Screens, checks every rule and saves, in that order. The switches are read
 * again inside the transaction, after any model call, so the kill switch
 * stops a post that was already on its way.
 */
async function publishPost(
  userId: string,
  input: {
    groupId: string;
    kind: CommunityPostKind;
    title: string;
    body: string;
    milestoneWeek?: number;
    screened: string;
    holdAs?: string;
    images?: readonly ImageInput[];
    sharedPostId?: string;
  },
  extra?: (tx: Tx, postId: string) => Promise<void>,
) {
  await ensureProfile(userId);
  await assertMember(userId, input.groupId);
  assertPlainText(input.screened);
  await checkImages(userId, input.images ?? []);
  let result = await screen(input.screened);
  if (input.holdAs) result = { ...result, status: 'held', flags: [...result.flags, input.holdAs] };
  const postId = newId();
  const now = new Date();
  await db.transaction(async (tx) => {
    await assertMayWrite(tx, userId, 'post');
    await assertMember(userId, input.groupId, tx);
    await tx.insert(communityPosts).values({
      id: postId,
      groupId: input.groupId,
      authorUserId: userId,
      kind: input.kind,
      title: input.title,
      body: input.body,
      status: result.status,
      flags: result.flags,
      isEmergency: result.isEmergency,
      milestoneWeek: input.milestoneWeek ?? null,
      sharedPostId: input.sharedPostId ?? null,
      lastActivityAt: now,
      createdAt: now,
    });
    await attachImages(tx, userId, 'post', postId, input.images ?? []);
    await extra?.(tx, postId);
    await reportFromScreening(tx, { targetType: 'post', targetId: postId, targetUserId: userId, groupId: input.groupId, result });
  });
  await alertIfUrgent(result, input.groupId, postId);
  return { post: await getPost(userId, postId), ...(await outcome(userId, result)) };
}

export const createPost = (userId: string, groupId: string, input: { body: string; images?: ImageInput[] }) =>
  publishPost(userId, { groupId, kind: 'member', title: '', body: input.body, screened: input.body, images: input.images });

export async function createPoll(userId: string, groupId: string, input: { topic: string; question: string; options: string[] }) {
  const labels = input.options.map((o) => o.trim());
  if (new Set(labels.map((l) => l.toLowerCase())).size !== labels.length) throw unprocessable('DUPLICATE_OPTIONS', 'Each answer must be different');
  const text = [input.question, ...labels].join('\n');
  return publishPost(
    userId,
    { groupId, kind: 'poll', title: input.question, body: '', screened: text, holdAs: isHealthText(text) ? 'medical_poll' : undefined },
    async (tx, postId) => {
      const pollId = newId();
      await tx.insert(communityPolls).values({
        id: pollId,
        postId,
        topic: input.topic,
        closesAt: new Date(Date.now() + COMMUNITY_CONFIG.poll.openDays * 86_400_000),
      });
      await tx.insert(communityPollOptions).values(labels.map((label, i) => ({ id: newId(), pollId, label, sortOrder: i })));
    },
  );
}

/**
 * A milestone. "I reached week X" (no moment, or 'week'): the week comes from
 * her pregnancy profile, never from the request. Any other moment: its title
 * comes from the fixed list in the config. Once per moment per group.
 */
export async function shareMilestone(userId: string, groupId: string, note: string, images: ImageInput[] = [], moment?: string) {
  if (moment && moment !== 'week') {
    const m = COMMUNITY_CONFIG.milestoneMoments.find((x) => x.key === moment);
    if (!m) throw unprocessable('UNKNOWN_MILESTONE', 'Choose one of the milestones offered');
    const [done] = await db
      .select({ id: communityPosts.id })
      .from(communityPosts)
      .where(
        and(
          eq(communityPosts.authorUserId, userId),
          eq(communityPosts.groupId, groupId),
          eq(communityPosts.kind, 'milestone'),
          eq(communityPosts.title, m.title),
          ne(communityPosts.status, 'deleted'),
        ),
      );
    if (done) throw conflict('ALREADY_SHARED', 'You have already shared this milestone here');
    return publishPost(userId, { groupId, kind: 'milestone', title: m.title, body: note, screened: note, images });
  }
  const week = await myPregnancyWeek(userId);
  if (!week) throw unprocessable('NO_MILESTONE', 'Add your due date first to share a milestone');
  const [again] = await db
    .select({ id: communityPosts.id })
    .from(communityPosts)
    .where(
      and(
        eq(communityPosts.authorUserId, userId),
        eq(communityPosts.groupId, groupId),
        eq(communityPosts.milestoneWeek, week),
        ne(communityPosts.status, 'deleted'),
      ),
    );
  if (again) throw conflict('ALREADY_SHARED', 'You have already shared this week here');
  return publishPost(userId, { groupId, kind: 'milestone', title: `I reached week ${week}`, body: note, milestoneWeek: week, screened: note, images });
}

/**
 * Reshares a post into one of her groups, with a few words of her own if
 * she likes. A reshare of a reshare shares the original. Only posts from
 * public groups can travel, so nothing leaves an invite-only group.
 */
export async function resharePost(userId: string, postId: string, input: { groupId: string; body: string }) {
  if (!(await getCommunityFlags()).community_sharing) throw new AppError(404, 'FEATURE_DISABLED', 'Sharing is switched off');
  await ensureProfile(userId);
  const { post: seen, group } = await readablePost(userId, postId);
  const [original] = seen.sharedPostId ? await db.select().from(communityPosts).where(eq(communityPosts.id, seen.sharedPostId)) : [seen];
  const [home] = original && original.id !== seen.id ? await db.select().from(communityGroups).where(eq(communityGroups.id, original.groupId)) : [group];
  if (
    !original ||
    original.status !== 'visible' ||
    !RESHAREABLE.includes(original.kind) ||
    seen.status !== 'visible' ||
    home?.status !== 'active' ||
    home.visibility !== 'public' ||
    group.visibility !== 'public'
  ) {
    throw forbidden('This post can’t be shared', 'NOT_SHAREABLE');
  }
  if (original.authorUserId && original.authorUserId !== userId && (await hiddenUserIds(userId)).has(original.authorUserId)) {
    throw notFound('Post');
  }
  const body = input.body.trim();
  return publishPost(userId, { groupId: input.groupId, kind: 'member', title: '', body, screened: body, sharedPostId: original.id });
}

/** Bookmarks a post she can read, or takes the bookmark away. Nobody is told. */
export async function setSaved(userId: string, postId: string, saved: boolean) {
  if (!(await getCommunityFlags()).community_sharing) throw new AppError(404, 'FEATURE_DISABLED', 'Saving is switched off');
  await ensureProfile(userId);
  if (!saved) {
    await db.delete(communitySavedPosts).where(and(eq(communitySavedPosts.userId, userId), eq(communitySavedPosts.postId, postId)));
    return { saved: false };
  }
  await readablePost(userId, postId);
  await db.insert(communitySavedPosts).values({ userId, postId }).onDuplicateKeyUpdate({ set: { postId } });
  return { saved: true };
}

/** Her saved posts, newest saved first. Ones she can no longer read are left out. */
export async function savedPosts(userId: string, pagination: Pagination) {
  if (!(await getCommunityFlags()).community_sharing) return page([], pagination);
  await ensureProfile(userId);
  const rows = await db
    .select({ post: communityPosts })
    .from(communitySavedPosts)
    .innerJoin(communityPosts, eq(communityPosts.id, communitySavedPosts.postId))
    .innerJoin(communityGroups, and(eq(communityGroups.id, communityPosts.groupId), eq(communityGroups.status, 'active')))
    .leftJoin(
      communityGroupMemberships,
      and(
        eq(communityGroupMemberships.groupId, communityPosts.groupId),
        eq(communityGroupMemberships.userId, userId),
        eq(communityGroupMemberships.status, 'active'),
      ),
    )
    .where(
      and(
        eq(communitySavedPosts.userId, userId),
        visibleOrOwn(userId),
        or(eq(communityGroups.visibility, 'public'), isNotNull(communityGroupMemberships.userId)),
        await notBlocked(userId),
      ),
    )
    .orderBy(desc(communitySavedPosts.createdAt), desc(communityPosts.id))
    .limit(pagination.limit)
    .offset(pagination.offset);
  return page(
    await serializePosts(
      userId,
      rows.map((r) => r.post),
      false,
    ),
    pagination,
  );
}

async function bumpReplies(tx: Tx, postId: string, by: 1 | -1) {
  await tx
    .update(communityPosts)
    .set({ replyCount: sql`GREATEST(0, ${communityPosts.replyCount} + ${by})`, ...(by === 1 ? { lastActivityAt: new Date() } : {}) })
    .where(eq(communityPosts.id, postId));
}

/** Tells the post's author, unless it is her own reply, she muted the group, or either blocked the other. */
async function notifyReply(post: Pick<Post, 'id' | 'groupId' | 'authorUserId'>, replierId: string | null) {
  const author = post.authorUserId;
  if (!author || author === replierId) return;
  if (replierId && (await hiddenUserIds(author)).has(replierId)) return;
  const [m] = await db
    .select({ status: communityGroupMemberships.status, mutedAt: communityGroupMemberships.mutedAt })
    .from(communityGroupMemberships)
    .where(and(eq(communityGroupMemberships.groupId, post.groupId), eq(communityGroupMemberships.userId, author)));
  if (m?.status !== 'active' || m.mutedAt) return;
  notifyMembers([author], { kind: 'reply', title: 'New reply', body: 'Someone replied to your post in the community.', postId: post.id });
}

export async function createReply(userId: string, postId: string, input: { body: string; parentId?: string; images?: ImageInput[] }) {
  await ensureProfile(userId);
  const { post } = await readablePost(userId, postId);
  if (post.kind === 'session') throw forbidden('Only the doctor and moderators reply in this thread', 'SESSION_REPLIES_RESTRICTED');
  await assertMember(userId, post.groupId);
  let parent: Reply | undefined;
  if (input.parentId) {
    [parent] = await db.select().from(communityReplies).where(and(eq(communityReplies.id, input.parentId), eq(communityReplies.postId, postId)));
    if (!parent || parent.status !== 'visible' || (parent.authorUserId && (await hiddenUserIds(userId)).has(parent.authorUserId))) throw notFound('Reply');
  }
  // At the deepest level a reply joins the same level instead of going deeper.
  const tooDeep = parent && parent.depth >= COMMUNITY_CONFIG.maxReplyDepth;
  const parentId = parent ? (tooDeep ? parent.parentId : parent.id) : null;
  const depth = parent ? (tooDeep ? parent.depth : parent.depth + 1) : 1;

  assertPlainText(input.body);
  await checkImages(userId, input.images ?? []);
  const result = await screen(input.body);
  const id = newId();
  await db.transaction(async (tx) => {
    await assertMayWrite(tx, userId, 'reply');
    await assertMember(userId, post.groupId, tx);
    const [fresh] = await tx.select({ status: communityPosts.status }).from(communityPosts).where(eq(communityPosts.id, postId)).for('update');
    if (fresh?.status !== 'visible') throw notFound('Post');
    await tx.insert(communityReplies).values({
      id,
      postId,
      parentId,
      depth,
      authorUserId: userId,
      body: input.body,
      status: result.status,
      flags: result.flags,
      isEmergency: result.isEmergency,
      createdAt: new Date(),
    });
    await attachImages(tx, userId, 'reply', id, input.images ?? []);
    if (result.status === 'visible') await bumpReplies(tx, postId, 1);
    await reportFromScreening(tx, { targetType: 'reply', targetId: id, targetUserId: userId, groupId: post.groupId, result });
  });
  await alertIfUrgent(result, post.groupId, id);
  if (result.status === 'visible') await notifyReply(post, userId);
  return { reply: { id, parentId, depth, status: result.status }, ...(await outcome(userId, result)) };
}

const editClosed = () => new AppError(409, 'EDIT_WINDOW_CLOSED', `You can edit for ${COMMUNITY_CONFIG.editWindowMinutes} minutes after posting`);

/** An edit passes the same checks as a new post. One that was held stays held until a moderator decides. */
export async function editPost(userId: string, postId: string, { body }: { body: string }) {
  const { post } = await readablePost(userId, postId);
  if (post.authorUserId !== userId || post.kind !== 'member') throw forbidden('You can only edit your own posts');
  assertPlainText(body);
  const result = await screen(body);
  const raised = await db.transaction(async (tx) => {
    await assertMayEdit(tx, userId, post.groupId);
    const [fresh] = await tx.select().from(communityPosts).where(eq(communityPosts.id, postId)).for('update');
    if (!fresh || !canEdit(fresh, true)) throw editClosed();
    const status = fresh.status === 'held' ? 'held' : result.status;
    const found = fresh.status === 'visible' && status === 'held' ? result : onlyNew(result, fresh.flags);
    await tx
      .update(communityPosts)
      .set({ body, status, flags: [...new Set([...fresh.flags, ...result.flags])], isEmergency: fresh.isEmergency || result.isEmergency, editedAt: new Date() })
      .where(eq(communityPosts.id, postId));
    await reportFromScreening(tx, { targetType: 'post', targetId: postId, targetUserId: userId, groupId: post.groupId, result: found });
    return { ...found, status };
  });
  await alertIfUrgent(raised, post.groupId, postId);
  return { post: await getPost(userId, postId), ...(await outcome(userId, { ...result, status: raised.status })) };
}

export async function editReply(userId: string, replyId: string, body: string) {
  const [reply] = await db.select().from(communityReplies).where(eq(communityReplies.id, replyId));
  if (!reply || reply.authorUserId !== userId || reply.authorKind !== 'member') throw notFound('Reply');
  const { post } = await readablePost(userId, reply.postId);
  assertPlainText(body);
  const result = await screen(body);
  const raised = await db.transaction(async (tx) => {
    await assertMayEdit(tx, userId, post.groupId);
    const [fresh] = await tx.select().from(communityReplies).where(eq(communityReplies.id, replyId)).for('update');
    if (!fresh || !canEdit(fresh, true)) throw editClosed();
    const status = fresh.status === 'held' ? 'held' : result.status;
    const found = fresh.status === 'visible' && status === 'held' ? result : onlyNew(result, fresh.flags);
    await tx
      .update(communityReplies)
      .set({ body, status, flags: [...new Set([...fresh.flags, ...result.flags])], isEmergency: fresh.isEmergency || result.isEmergency, editedAt: new Date() })
      .where(eq(communityReplies.id, replyId));
    if (fresh.status === 'visible' && status === 'held') await bumpReplies(tx, reply.postId, -1);
    await reportFromScreening(tx, { targetType: 'reply', targetId: replyId, targetUserId: userId, groupId: post.groupId, result: found });
    return { ...found, status };
  });
  await alertIfUrgent(raised, post.groupId, replyId);
  return { reply: { id: replyId, status: raised.status }, ...(await outcome(userId, { ...result, status: raised.status })) };
}

/** Everything needed to post, without using up one of today's posts. */
async function assertMayEdit(tx: Tx, userId: string, groupId: string) {
  await assertMayWrite(tx, userId, 'edit');
  await assertMember(userId, groupId, tx);
}

/** Rules that already raised this item don't raise it again, unless the edit took it off display: then it must be in the queue. */
function onlyNew(result: ScreeningResult, before: string[]): ScreeningResult {
  const flags = result.flags.filter((f) => !before.includes(f));
  return { ...result, flags, isUrgent: result.isUrgent && flags.length > 0 };
}

/** Always allowed, even while posting is closed or she is suspended. */
export async function deletePost(userId: string, postId: string) {
  const result = await db
    .update(communityPosts)
    .set({ status: 'deleted', deletedAt: new Date(), pinnedAt: null })
    .where(and(eq(communityPosts.id, postId), eq(communityPosts.authorUserId, userId), ne(communityPosts.status, 'deleted')));
  if (!result[0].affectedRows) throw notFound('Post');
}

export async function deleteReply(userId: string, replyId: string) {
  await db.transaction(async (tx) => {
    const [reply] = await tx.select().from(communityReplies).where(eq(communityReplies.id, replyId)).for('update');
    if (!reply || reply.authorUserId !== userId || reply.authorKind !== 'member' || reply.status === 'deleted') throw notFound('Reply');
    await tx.update(communityReplies).set({ status: 'deleted', deletedAt: new Date(), pinnedAt: null }).where(eq(communityReplies.id, replyId));
    if (reply.status === 'visible') await bumpReplies(tx, reply.postId, -1);
  });
}

// ─── Votes, reactions and polls ──────────────────────────────────────────────

/** 1 up, -1 down, 0 to take it back. */
export async function vote(userId: string, type: 'post' | 'reply', id: string, value: -1 | 0 | 1) {
  await ensureProfile(userId);
  const table = type === 'post' ? communityPosts : communityReplies;
  let postId = id;
  let replyAuthorId: string | null = null;
  if (type === 'reply') {
    const [reply] = await db.select().from(communityReplies).where(eq(communityReplies.id, id));
    if (!reply || reply.status !== 'visible') throw notFound('Reply');
    postId = reply.postId;
    replyAuthorId = reply.authorUserId;
    if (replyAuthorId && (await hiddenUserIds(userId)).has(replyAuthorId)) throw notFound('Reply');
  }
  const { post } = await readablePost(userId, postId);
  if ((type === 'post' ? post.authorUserId : replyAuthorId) === userId) throw conflict('OWN_CONTENT', "You can't vote on your own post");
  return db.transaction(async (tx) => {
    await assertMayWrite(tx, userId, 'vote');
    await assertMember(userId, post.groupId, tx);
    const mine = and(eq(communityVotes.userId, userId), eq(communityVotes.targetType, type), eq(communityVotes.targetId, id));
    // The row exists before it is locked: locking a missing row makes voters at the same moment deadlock.
    await tx.insert(communityVotes).ignore().values({ id: newId(), userId, targetType: type, targetId: id, value: 0 });
    const [before] = await tx.select().from(communityVotes).where(mine).for('update');
    const change = value - before!.value;
    if (change !== 0) {
      await tx.update(communityVotes).set({ value }).where(mine);
      await tx.update(table).set({ score: sql`${table.score} + ${change}` }).where(eq(table.id, id));
    }
    const [row] = await tx.select({ score: table.score }).from(table).where(eq(table.id, id)).for('update');
    return { score: row!.score, myVote: value };
  });
}

/** "Me too" on a post. Separate from votes. */
export async function setMeToo(userId: string, postId: string, on: boolean) {
  await ensureProfile(userId);
  const { post } = await readablePost(userId, postId);
  return db.transaction(async (tx) => {
    await assertMayWrite(tx, userId, 'vote');
    await assertMember(userId, post.groupId, tx);
    const mine = and(eq(communityReactions.postId, postId), eq(communityReactions.userId, userId));
    // The post is locked first: adding a reaction takes a shared lock on it, so two people at the same moment would deadlock.
    await tx.select({ id: communityPosts.id }).from(communityPosts).where(eq(communityPosts.id, postId)).for('update');
    const [result] = on
      ? await tx.insert(communityReactions).ignore().values({ id: newId(), postId, userId })
      : await tx.delete(communityReactions).where(mine);
    if (result.affectedRows) {
      await tx.update(communityPosts).set({ meTooCount: sql`GREATEST(0, ${communityPosts.meTooCount} + ${on ? 1 : -1})` }).where(eq(communityPosts.id, postId));
    }
    const [row] = await tx.select({ n: communityPosts.meTooCount }).from(communityPosts).where(eq(communityPosts.id, postId)).for('update');
    return { meTooCount: row!.n, myMeToo: on };
  });
}

export async function votePoll(userId: string, postId: string, optionId: string) {
  await ensureProfile(userId);
  const { post } = await readablePost(userId, postId);
  await db.transaction(async (tx) => {
    await assertMayWrite(tx, userId, 'vote');
    await assertMember(userId, post.groupId, tx);
    const [option] = await tx
      .select({ pollId: communityPolls.id, closesAt: communityPolls.closesAt })
      .from(communityPollOptions)
      .innerJoin(communityPolls, eq(communityPolls.id, communityPollOptions.pollId))
      .where(and(eq(communityPolls.postId, postId), eq(communityPollOptions.id, optionId)));
    if (!option) throw notFound('Answer');
    if (option.closesAt <= new Date()) throw conflict('POLL_CLOSED', 'This poll has closed');
    const [voted] = await tx
      .select({ id: communityPollVotes.id })
      .from(communityPollVotes)
      .where(and(eq(communityPollVotes.pollId, option.pollId), eq(communityPollVotes.userId, userId)));
    if (voted) throw conflict('ALREADY_VOTED', 'You have already voted in this poll');
    await tx.insert(communityPollVotes).values({ id: newId(), pollId: option.pollId, optionId, userId });
  });
  return getPost(userId, postId);
}

/** Puts a held or hidden item back, or hides it, keeping the reply count right. For moderators. */
export async function setContentStatus(tx: Tx, type: 'post' | 'reply', id: string, to: 'visible' | 'hidden') {
  if (type === 'post') {
    const [post] = await tx.select().from(communityPosts).where(eq(communityPosts.id, id)).for('update');
    if (!post) throw notFound('Post');
    if (post.status === 'deleted') throw conflict('ALREADY_DELETED', 'The author has deleted this');
    if (post.status === to) throw conflict('NO_CHANGE', to === 'visible' ? 'This is already visible' : 'This is already hidden');
    await tx
      .update(communityPosts)
      .set({ status: to, ...(to === 'hidden' ? { pinnedAt: null } : post.status === 'held' ? { lastActivityAt: new Date() } : {}) })
      .where(eq(communityPosts.id, id));
    return { was: post.status, afterCommit: async () => {} };
  }
  const [reply] = await tx.select().from(communityReplies).where(eq(communityReplies.id, id)).for('update');
  if (!reply) throw notFound('Reply');
  if (reply.status === 'deleted') throw conflict('ALREADY_DELETED', 'The author has deleted this');
  if (reply.status === to) throw conflict('NO_CHANGE', to === 'visible' ? 'This is already visible' : 'This is already hidden');
  await tx
    .update(communityReplies)
    .set({ status: to, ...(to === 'hidden' ? { pinnedAt: null } : {}) })
    .where(eq(communityReplies.id, id));
  if (to === 'visible') await bumpReplies(tx, reply.postId, 1);
  else if (reply.status === 'visible') await bumpReplies(tx, reply.postId, -1);
  return {
    was: reply.status,
    // A reply that was waiting for review is new to the post's author only now.
    afterCommit: async () => {
      if (to !== 'visible' || reply.status !== 'held') return;
      const [post] = await db.select().from(communityPosts).where(eq(communityPosts.id, reply.postId));
      if (post?.status === 'visible') await notifyReply(post, reply.authorUserId);
    },
  };
}

/** A reply from staff or a doctor: not screened (doctors may name medicines), still no links. */
export async function insertTeamReply(
  tx: Tx,
  input: { postId: string; body: string; authorKind: 'doctor' | 'staff'; authorUserId?: string; authorAdminId?: string; onBehalfOfDoctorId?: string; questionId?: string },
) {
  assertPlainText(input.body);
  const id = newId();
  const now = new Date();
  await tx.insert(communityReplies).values({
    id,
    postId: input.postId,
    authorKind: input.authorKind,
    authorUserId: input.authorUserId ?? null,
    authorAdminId: input.authorAdminId ?? null,
    onBehalfOfDoctorId: input.onBehalfOfDoctorId ?? null,
    questionId: input.questionId ?? null,
    body: input.body,
    status: 'visible',
    flags: [],
    createdAt: now,
  });
  await bumpReplies(tx, input.postId, 1);
  return id;
}

export { notifyReply };
