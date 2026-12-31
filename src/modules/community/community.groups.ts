import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';
import { db, type Tx } from '../../db/client.js';
import {
  admins,
  communityGroupInvites,
  communityGroupMemberships,
  communityGroupModerators,
  communityGroups,
} from '../../db/schema/index.js';
import { conflict, forbidden, notFound } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { assertMayWrite, ensureProfile, membershipOf, type CommunityGroup } from './community.access.js';
import { COMMUNITY_CONFIG } from './community.config.js';

/** Groups as members see them. */

export async function memberCounts(groupIds: string[]): Promise<Map<string, number>> {
  if (!groupIds.length) return new Map();
  const rows = await db
    .select({ groupId: communityGroupMemberships.groupId, n: count() })
    .from(communityGroupMemberships)
    .where(and(inArray(communityGroupMemberships.groupId, groupIds), eq(communityGroupMemberships.status, 'active')))
    .groupBy(communityGroupMemberships.groupId);
  return new Map(rows.map((r) => [r.groupId, r.n]));
}

const sizeLimitOf = (g: Pick<CommunityGroup, 'sizeLimit'>) => g.sizeLimit ?? COMMUNITY_CONFIG.defaultGroupSizeLimit;

/** First names only: members see who looks after the group, not staff accounts. */
async function moderatorNames(groupIds: string[]) {
  const map = new Map<string, string[]>();
  if (!groupIds.length) return map;
  const rows = await db
    .select({ groupId: communityGroupModerators.groupId, name: admins.name })
    .from(communityGroupModerators)
    .innerJoin(admins, eq(admins.id, communityGroupModerators.adminId))
    .where(and(inArray(communityGroupModerators.groupId, groupIds), eq(admins.status, 'active')));
  for (const r of rows) map.set(r.groupId, [...(map.get(r.groupId) ?? []), r.name.trim().split(/\s+/)[0] || 'Moderator']);
  return map;
}

async function serialize(userId: string, groups: CommunityGroup[]) {
  const ids = groups.map((g) => g.id);
  const [counts, moderators, memberships, invites] = await Promise.all([
    memberCounts(ids),
    moderatorNames(ids),
    ids.length
      ? db.select().from(communityGroupMemberships).where(and(eq(communityGroupMemberships.userId, userId), inArray(communityGroupMemberships.groupId, ids)))
      : [],
    ids.length
      ? db
          .select({ groupId: communityGroupInvites.groupId })
          .from(communityGroupInvites)
          .where(and(eq(communityGroupInvites.userId, userId), eq(communityGroupInvites.status, 'pending'), inArray(communityGroupInvites.groupId, ids)))
      : [],
  ]);
  const mine = new Map(memberships.map((m) => [m.groupId, m]));
  const invited = new Set(invites.map((i) => i.groupId));
  return groups.map((g) => {
    const m = mine.get(g.id);
    const members = counts.get(g.id) ?? 0;
    return {
      id: g.id,
      kind: g.kind,
      name: g.name,
      description: g.description,
      rules: g.rules,
      visibility: g.visibility,
      dueMonth: g.dueMonth,
      city: g.city,
      imageUrl: g.imageUrl ?? null,
      memberCount: members,
      isFull: members >= sizeLimitOf(g),
      moderators: moderators.get(g.id) ?? [],
      membership: m && m.status !== 'left' && m.status !== 'declined' ? m.status : null,
      isInvited: invited.has(g.id) && m?.status !== 'active',
      isMuted: Boolean(m?.mutedAt),
    };
  });
}

export async function listGroups(userId: string) {
  await ensureProfile(userId);
  const groups = await db.select().from(communityGroups).where(eq(communityGroups.status, 'active')).orderBy(asc(communityGroups.name));
  return { items: await serialize(userId, groups) };
}

/** Name, description and rules are shown to everyone, so people can decide whether to ask to join. */
export async function getGroup(userId: string, groupId: string) {
  const [group] = await db.select().from(communityGroups).where(and(eq(communityGroups.id, groupId), eq(communityGroups.status, 'active')));
  if (!group) throw notFound('Group');
  return (await serialize(userId, [group]))[0]!;
}

/** Makes her an active member, inside the size limit. The group row is locked so it can't overfill. */
export async function activateMembership(tx: Tx, group: CommunityGroup, userId: string) {
  await tx.select({ id: communityGroups.id }).from(communityGroups).where(eq(communityGroups.id, group.id)).for('update');
  // A locking read sees rows committed by whoever held the lock before.
  const active = await tx
    .select({ id: communityGroupMemberships.id })
    .from(communityGroupMemberships)
    .where(and(eq(communityGroupMemberships.groupId, group.id), eq(communityGroupMemberships.status, 'active')))
    .for('update');
  if (active.length >= sizeLimitOf(group)) throw conflict('GROUP_FULL', 'This group is full');
  const now = new Date();
  await tx
    .insert(communityGroupMemberships)
    .values({ id: newId(), groupId: group.id, userId, status: 'active', joinedAt: now })
    .onDuplicateKeyUpdate({ set: { status: 'active', joinedAt: now, updatedAt: now } });
}

/** Public groups: joined at once. Invite-only: joined with an invite, otherwise a request for the moderators. */
export async function joinGroup(userId: string, groupId: string) {
  await ensureProfile(userId);
  return db.transaction(async (tx) => {
    await assertMayWrite(tx, userId, 'join');
    const [group] = await tx.select().from(communityGroups).where(and(eq(communityGroups.id, groupId), eq(communityGroups.status, 'active')));
    if (!group) throw notFound('Group');
    const current = await membershipOf(userId, groupId, tx);
    if (current?.status === 'active' || current?.status === 'requested') return { membership: current.status };
    if (current?.status === 'removed') throw forbidden('A moderator removed you from this group', 'REMOVED_FROM_GROUP');
    if (group.visibility === 'invite_only') {
      const invited = await tx
        .update(communityGroupInvites)
        .set({ status: 'accepted' })
        .where(and(eq(communityGroupInvites.groupId, groupId), eq(communityGroupInvites.userId, userId), eq(communityGroupInvites.status, 'pending')));
      if (!invited[0].affectedRows) {
        await tx
          .insert(communityGroupMemberships)
          .values({ id: newId(), groupId, userId, status: 'requested' })
          .onDuplicateKeyUpdate({ set: { status: 'requested', updatedAt: new Date() } });
        return { membership: 'requested' as const };
      }
    }
    await activateMembership(tx, group, userId);
    return { membership: 'active' as const };
  });
}

export async function leaveGroup(userId: string, groupId: string) {
  await db
    .update(communityGroupMemberships)
    .set({ status: 'left', mutedAt: null })
    .where(
      and(
        eq(communityGroupMemberships.groupId, groupId),
        eq(communityGroupMemberships.userId, userId),
        inArray(communityGroupMemberships.status, ['active', 'requested']),
      ),
    );
}

export async function muteGroup(userId: string, groupId: string, muted: boolean) {
  const result = await db
    .update(communityGroupMemberships)
    .set({ mutedAt: muted ? new Date() : null, updatedAt: sql`CURRENT_TIMESTAMP(3)` })
    .where(and(eq(communityGroupMemberships.groupId, groupId), eq(communityGroupMemberships.userId, userId), eq(communityGroupMemberships.status, 'active')));
  if (!result[0].affectedRows) throw forbidden('Join this group first', 'NOT_A_MEMBER');
  return { isMuted: muted };
}
