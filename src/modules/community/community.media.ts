import { and, asc, count, eq, inArray } from 'drizzle-orm';
import { db, type Tx } from '../../db/client.js';
import {
  COMMUNITY_EMOJIS,
  communityEmojiReactions,
  communityMedia,
  communityPosts,
  communityReplies,
  type CommunityEmoji,
  type CommunityMediaTarget,
} from '../../db/schema/index.js';
import { AppError, notFound } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { fileUrlsById, ownedReadyFiles } from '../files/files.service.js';
import { assertMayWrite, assertMember, ensureProfile, hiddenUserIds } from './community.access.js';
import { getCommunityFlags, type CommunityFlags } from './community.flags.js';
import type { ImageInput } from './community.schemas.js';

/**
 * Photos on posts and replies, and emoji reactions. Kept apart from the post
 * code: both only add to what a post or reply already has.
 */

const disabled = () => new AppError(404, 'FEATURE_DISABLED', 'This feature is not available');

// ─── Photos ──────────────────────────────────────────────────────────────────

/**
 * Checks the photos before anything is saved: switched on, and every one
 * hers, a community photo, uploaded and not used anywhere yet.
 */
export async function checkImages(userId: string, images: readonly ImageInput[], flags?: CommunityFlags) {
  if (!images.length) return;
  if (!(flags ?? (await getCommunityFlags())).community_photos) {
    throw new AppError(403, 'PHOTOS_OFF', "Photos can't be added right now. Please post without them.");
  }
  await ownedReadyFiles(
    userId,
    images.map((i) => i.fileId),
    'community_image',
  );
  const used = await db
    .select({ fileId: communityMedia.fileId })
    .from(communityMedia)
    .where(
      inArray(
        communityMedia.fileId,
        images.map((i) => i.fileId),
      ),
    );
  if (used.length) throw new AppError(409, 'PHOTO_USED', 'One of the photos was already posted. Please add it again.');
}

/** Inside the post's or reply's own transaction, after [checkImages]. */
export async function attachImages(tx: Tx, userId: string, targetType: CommunityMediaTarget, targetId: string, images: readonly ImageInput[]) {
  if (!images.length) return;
  await tx.insert(communityMedia).values(
    images.map((img, i) => ({
      id: newId(),
      targetType,
      targetId,
      fileId: img.fileId,
      uploaderUserId: userId,
      sortOrder: i,
      width: img.width ?? null,
      height: img.height ?? null,
    })),
  );
}

export type MediaView = { id: string; url: string; width: number | null; height: number | null };

/** The photos of each post or reply, in order. None while photos are switched off. */
export async function mediaOf(targetType: CommunityMediaTarget, ids: readonly string[], flags?: CommunityFlags) {
  if (!ids.length || !(flags ?? (await getCommunityFlags())).community_photos) return new Map<string, MediaView[]>();
  return loadMedia(targetType, ids);
}

/** For moderators: the photos even while members can't see them, so reports can still be judged. */
export const mediaForModerators = (targetType: CommunityMediaTarget, ids: readonly string[]) => loadMedia(targetType, ids);

async function loadMedia(targetType: CommunityMediaTarget, ids: readonly string[]) {
  const out = new Map<string, MediaView[]>();
  if (!ids.length) return out;
  const rows = await db
    .select()
    .from(communityMedia)
    .where(and(eq(communityMedia.targetType, targetType), inArray(communityMedia.targetId, [...ids])))
    .orderBy(asc(communityMedia.sortOrder));
  if (!rows.length) return out;
  const urls = await fileUrlsById(rows.map((r) => r.fileId));
  for (const r of rows) {
    const url = urls.get(r.fileId);
    if (!url) continue;
    const list = out.get(r.targetId) ?? [];
    list.push({ id: r.id, url, width: r.width, height: r.height });
    out.set(r.targetId, list);
  }
  return out;
}

// ─── Emoji reactions ─────────────────────────────────────────────────────────

export type ReactionsView = { counts: Partial<Record<CommunityEmoji, number>>; total: number; mine: CommunityEmoji | null };
const NONE: ReactionsView = { counts: {}, total: 0, mine: null };

/** Counts per emoji and her own, for each post or reply. Empty while reactions are switched off. */
export async function reactionsOf(userId: string, targetType: CommunityMediaTarget, ids: readonly string[], flags?: CommunityFlags) {
  const out = new Map<string, ReactionsView>();
  if (!ids.length || !(flags ?? (await getCommunityFlags())).community_reactions) return out;
  const where = and(eq(communityEmojiReactions.targetType, targetType), inArray(communityEmojiReactions.targetId, [...ids]));
  const [counts, mine] = await Promise.all([
    db
      .select({ targetId: communityEmojiReactions.targetId, emoji: communityEmojiReactions.emoji, n: count() })
      .from(communityEmojiReactions)
      .where(where)
      .groupBy(communityEmojiReactions.targetId, communityEmojiReactions.emoji),
    db
      .select({ targetId: communityEmojiReactions.targetId, emoji: communityEmojiReactions.emoji })
      .from(communityEmojiReactions)
      .where(and(where, eq(communityEmojiReactions.userId, userId))),
  ]);
  for (const c of counts) {
    const view = out.get(c.targetId) ?? { counts: {}, total: 0, mine: null };
    view.counts[c.emoji] = c.n;
    view.total += c.n;
    out.set(c.targetId, view);
  }
  for (const m of mine) out.set(m.targetId, { ...(out.get(m.targetId) ?? NONE), mine: m.emoji });
  return out;
}

export const reactionView = (map: Map<string, ReactionsView>, id: string): ReactionsView => map.get(id) ?? NONE;

/** The post (and its group) a reaction is for, if she may see it. */
async function reactionTarget(userId: string, targetType: CommunityMediaTarget, id: string) {
  const hidden = await hiddenUserIds(userId);
  if (targetType === 'post') {
    const [p] = await db
      .select({ groupId: communityPosts.groupId, status: communityPosts.status, author: communityPosts.authorUserId })
      .from(communityPosts)
      .where(eq(communityPosts.id, id));
    if (!p || p.status !== 'visible' || (p.author && hidden.has(p.author))) throw notFound('Post');
    return { groupId: p.groupId, author: p.author };
  }
  const [r] = await db
    .select({ groupId: communityPosts.groupId, status: communityReplies.status, postStatus: communityPosts.status, author: communityReplies.authorUserId })
    .from(communityReplies)
    .innerJoin(communityPosts, eq(communityPosts.id, communityReplies.postId))
    .where(eq(communityReplies.id, id));
  if (!r || r.status !== 'visible' || r.postStatus !== 'visible' || (r.author && hidden.has(r.author))) throw notFound('Reply');
  return { groupId: r.groupId, author: r.author };
}

/** Sets her emoji on a post or reply, replaces it, or takes it back (null). Answers with the new counts. */
export async function setReaction(userId: string, targetType: CommunityMediaTarget, id: string, emoji: CommunityEmoji | null) {
  if (!(await getCommunityFlags()).community_reactions) throw disabled();
  await ensureProfile(userId);
  const target = await reactionTarget(userId, targetType, id);
  await db.transaction(async (tx) => {
    await assertMayWrite(tx, userId, 'vote');
    await assertMember(userId, target.groupId, tx);
    const mine = and(eq(communityEmojiReactions.userId, userId), eq(communityEmojiReactions.targetType, targetType), eq(communityEmojiReactions.targetId, id));
    if (!emoji) {
      await tx.delete(communityEmojiReactions).where(mine);
      return;
    }
    await tx
      .insert(communityEmojiReactions)
      .values({ id: newId(), userId, targetType, targetId: id, emoji })
      .onDuplicateKeyUpdate({ set: { emoji, updatedAt: new Date() } });
  });
  return reactionView(await reactionsOf(userId, targetType, [id]), id);
}

export const EMOJIS = COMMUNITY_EMOJIS;
