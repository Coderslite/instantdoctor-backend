import { and, asc, count, desc, eq, gt, inArray, lt } from 'drizzle-orm';
import { env } from '../../config/env.js';
import { db } from '../../db/client.js';
import {
  admins,
  communityGroupInvites,
  communityGroupMemberships,
  communityGroupModerators,
  communityGroups,
  communityModeratorRoster,
  communityPosts,
  communityProfiles,
  communityReplies,
  communityStaff,
  users,
} from '../../db/schema/index.js';
import { can } from '../../lib/admin-access.js';
import { conflict, notFound, unprocessable } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { page, type Pagination } from '../../lib/pagination.js';
import { slugify } from '../blog/blog.content.js';
import { assertLead, audit, type Actor, type StaffRole } from './community.audit.js';
import { COMMUNITY_CONFIG } from './community.config.js';
import { assertKillSwitchOff, getCommunityFlags, onDutyNow, postingClosedBy, setCommunityFlags, type CommunityFlags } from './community.flags.js';
import { activateMembership, memberCounts } from './community.groups.js';
import { queueCounts } from './community.moderation.js';
import { mediaForModerators } from './community.media.js';
import { notifyMembers } from './community.notify.js';
import { phoneRequired, smsSender } from './community.phone.js';
import { assertPlainText, insertTeamReply, notifyReply } from './community.posts.js';

/** Groups, staff threads, staff roles, the duty roster and the switches. */

export async function overview(actor: Actor) {
  const flags = await getCommunityFlags();
  const [closedBy, duty, counts] = await Promise.all([postingClosedBy(flags), onDutyNow(), queueCounts()]);
  const C = COMMUNITY_CONFIG;
  return {
    me: { adminId: actor.adminId, role: actor.role },
    flags,
    postingClosedBy: closedBy,
    onDuty: duty.map((d) => ({ id: d.id, name: d.name })),
    counts,
    /** What is still missing before launch. */
    setup: {
      phoneChecksReady: smsSender() !== null,
      phoneCheckRequired: phoneRequired(),
      screeningModel: env.COMMUNITY_SCREENING_PROVIDER !== 'none',
      legalContactSet: C.legalContact !== null,
      policyApproved: C.policy.status === 'approved',
    },
    settings: {
      waitingPeriodHours: C.waitingPeriodHours,
      rateLimits: C.rateLimits,
      editWindowMinutes: C.editWindowMinutes,
      defaultGroupSizeLimit: C.defaultGroupSizeLimit,
      pollTopics: C.pollTopics,
      responseTimes: C.responseTimes,
      dutyHours: C.dutyHours,
      readOnlyWhenNobodyOnDuty: C.readOnlyWhenNobodyOnDuty,
      retentionDays: C.retentionDays,
      maxSuspensionDays: C.maxSuspensionDays,
    },
  };
}

/** Any moderator can close posting at once. Opening it again, and the other switches, are for leads. */
export async function updateFlags(actor: Actor, input: Partial<CommunityFlags> & { reason: string }) {
  const { reason, ...patch } = input;
  const onlyClosing = Object.keys(patch).length === 1 && patch.community_kill_switch === true;
  if (!onlyClosing) assertLead(actor);
  return db.transaction(async (tx) => {
    const { before, after } = await setCommunityFlags(tx, patch);
    await audit(tx, actor, onlyClosing ? 'switch.kill_on' : 'switch.change', { targetType: 'switches', reason, details: { before, after } });
    return after;
  });
}

// ─── Groups ──────────────────────────────────────────────────────────────────

export interface GroupInput {
  kind: (typeof communityGroups.$inferInsert)['kind'];
  name: string;
  description: string;
  rules: string | null;
  visibility: 'public' | 'invite_only';
  dueMonth: string | null;
  city: string | null;
  sizeLimit: number | null;
}

export async function adminGroups() {
  const groups = await db.select().from(communityGroups).orderBy(asc(communityGroups.status), asc(communityGroups.name));
  const [counts, mods, requests] = await Promise.all([
    memberCounts(groups.map((g) => g.id)),
    db
      .select({ groupId: communityGroupModerators.groupId, id: admins.id, name: admins.name })
      .from(communityGroupModerators)
      .innerJoin(admins, eq(admins.id, communityGroupModerators.adminId)),
    db
      .select({ groupId: communityGroupMemberships.groupId, n: count() })
      .from(communityGroupMemberships)
      .where(eq(communityGroupMemberships.status, 'requested'))
      .groupBy(communityGroupMemberships.groupId),
  ]);
  const waiting = new Map(requests.map((r) => [r.groupId, r.n]));
  return {
    items: groups.map((g) => ({
      id: g.id,
      kind: g.kind,
      name: g.name,
      description: g.description,
      rules: g.rules,
      visibility: g.visibility,
      dueMonth: g.dueMonth,
      city: g.city,
      imageUrl: g.imageUrl ?? null,
      sizeLimit: g.sizeLimit,
      status: g.status,
      memberCount: counts.get(g.id) ?? 0,
      joinRequests: waiting.get(g.id) ?? 0,
      moderators: mods.filter((m) => m.groupId === g.id).map(({ id, name }) => ({ id, name })),
    })),
  };
}

const checkKind = (g: Pick<GroupInput, 'kind' | 'dueMonth' | 'city'>) => {
  if (g.kind === 'due_month' && !g.dueMonth) throw unprocessable('DUE_MONTH_REQUIRED', 'Choose the due month');
  if (g.kind === 'city' && !g.city) throw unprocessable('CITY_REQUIRED', 'Enter the city');
};

export async function createGroup(actor: Actor, input: GroupInput) {
  assertLead(actor);
  checkKind(input);
  const id = newId();
  await db.transaction(async (tx) => {
    // The id's end keeps two groups with the same name apart.
    await tx.insert(communityGroups).values({ id, slug: `${slugify(input.name, 60) || 'group'}-${id.slice(-8).toLowerCase()}`, ...input, createdByAdminId: actor.adminId });
    await audit(tx, actor, 'group.create', { targetType: 'group', targetId: id, details: { ...input } });
  });
  return { id };
}

export async function updateGroup(actor: Actor, id: string, input: Partial<GroupInput> & { status?: 'active' | 'archived' }) {
  assertLead(actor);
  await db.transaction(async (tx) => {
    const [group] = await tx.select().from(communityGroups).where(eq(communityGroups.id, id)).for('update');
    if (!group) throw notFound('Group');
    checkKind({ ...group, ...input });
    await tx.update(communityGroups).set({ ...input, updatedAt: new Date() }).where(eq(communityGroups.id, id));
    await audit(tx, actor, input.status === 'archived' ? 'group.archive' : 'group.update', { targetType: 'group', targetId: id, details: input });
  });
}

/** Sets the group's picture (a public link from an upload), or takes it away with null. */
export async function setGroupImage(actor: Actor, id: string, imageUrl: string | null) {
  assertLead(actor);
  await db.transaction(async (tx) => {
    const [group] = await tx.select({ id: communityGroups.id }).from(communityGroups).where(eq(communityGroups.id, id)).for('update');
    if (!group) throw notFound('Group');
    await tx.update(communityGroups).set({ imageUrl, updatedAt: new Date() }).where(eq(communityGroups.id, id));
    await audit(tx, actor, imageUrl ? 'group.image' : 'group.image_remove', { targetType: 'group', targetId: id, details: {} });
  });
  return { imageUrl };
}

export async function setGroupModerators(actor: Actor, groupId: string, adminIds: string[]) {
  assertLead(actor);
  const ids = [...new Set(adminIds)];
  const staff = await staffIds();
  if (ids.some((id) => !staff.has(id))) throw unprocessable('NOT_COMMUNITY_STAFF', 'Give them a community role first');
  await db.transaction(async (tx) => {
    const [group] = await tx.select({ id: communityGroups.id }).from(communityGroups).where(eq(communityGroups.id, groupId)).for('update');
    if (!group) throw notFound('Group');
    await tx.delete(communityGroupModerators).where(eq(communityGroupModerators.groupId, groupId));
    if (ids.length) await tx.insert(communityGroupModerators).values(ids.map((adminId) => ({ id: newId(), groupId, adminId })));
    await audit(tx, actor, 'group.moderators', { targetType: 'group', targetId: groupId, details: { adminIds: ids } });
  });
}

export async function groupMembers(groupId: string, status: 'active' | 'requested' | 'removed', pagination: Pagination) {
  const rows = await db
    .select({ userId: communityGroupMemberships.userId, displayName: communityProfiles.displayName, since: communityGroupMemberships.updatedAt })
    .from(communityGroupMemberships)
    .leftJoin(communityProfiles, eq(communityProfiles.userId, communityGroupMemberships.userId))
    .where(and(eq(communityGroupMemberships.groupId, groupId), eq(communityGroupMemberships.status, status)))
    .orderBy(desc(communityGroupMemberships.updatedAt), asc(communityGroupMemberships.id))
    .limit(pagination.limit)
    .offset(pagination.offset);
  return page(
    rows.map((r) => ({ ...r, displayName: r.displayName ?? 'Member' })),
    pagination,
  );
}

export async function decideJoinRequest(actor: Actor, groupId: string, userId: string, input: { approve: boolean; reason?: string }) {
  const name = await db.transaction(async (tx) => {
    const [group] = await tx.select().from(communityGroups).where(eq(communityGroups.id, groupId)).for('update');
    if (!group) throw notFound('Group');
    const where = and(eq(communityGroupMemberships.groupId, groupId), eq(communityGroupMemberships.userId, userId));
    const [row] = await tx.select({ status: communityGroupMemberships.status }).from(communityGroupMemberships).where(where).for('update');
    if (row?.status !== 'requested') throw conflict('NO_CHANGE', 'This request has already been handled');
    if (input.approve) await activateMembership(tx, group, userId);
    else await tx.update(communityGroupMemberships).set({ status: 'declined' }).where(where);
    await audit(tx, actor, input.approve ? 'group.request_approve' : 'group.request_decline', { targetType: 'user', targetId: userId, reason: input.reason, details: { groupId } });
    return group.name;
  });
  notifyMembers([userId], {
    kind: 'membership',
    title: input.approve ? 'You’re in' : 'Join request',
    body: input.approve ? `Your request to join ${name} was approved.` : `Your request to join ${name} was not approved.`,
  });
}

/** Invites someone by the email on their account. Also lets back in a person who was removed from the group. */
export async function inviteToGroup(actor: Actor, groupId: string, email: string) {
  const [user] = await db.select({ id: users.id }).from(users).where(and(eq(users.email, email.toLowerCase()), eq(users.role, 'user')));
  if (!user) throw notFound('Account');
  const name = await db.transaction(async (tx) => {
    const [group] = await tx.select().from(communityGroups).where(and(eq(communityGroups.id, groupId), eq(communityGroups.status, 'active')));
    if (!group) throw notFound('Group');
    const [m] = await tx
      .select({ status: communityGroupMemberships.status })
      .from(communityGroupMemberships)
      .where(and(eq(communityGroupMemberships.groupId, groupId), eq(communityGroupMemberships.userId, user.id)))
      .for('update');
    if (m?.status === 'active') throw conflict('ALREADY_A_MEMBER', 'They are already in this group');
    if (m?.status === 'removed')
      await tx
        .update(communityGroupMemberships)
        .set({ status: 'left' })
        .where(and(eq(communityGroupMemberships.groupId, groupId), eq(communityGroupMemberships.userId, user.id)));
    await tx
      .insert(communityGroupInvites)
      .values({ id: newId(), groupId, userId: user.id, invitedByAdminId: actor.adminId })
      .onDuplicateKeyUpdate({ set: { status: 'pending', invitedByAdminId: actor.adminId } });
    await audit(tx, actor, 'group.invite', { targetType: 'user', targetId: user.id, details: { groupId } });
    return group.name;
  });
  notifyMembers([user.id], { kind: 'membership', title: 'You’re invited', body: `You’ve been invited to join ${name}.` });
}

// ─── Threads ─────────────────────────────────────────────────────────────────

/** A pinned thread from the team. A new weekly thread takes the place of the last one. */
export async function createStaffThread(actor: Actor, groupId: string, input: { title: string; body: string; isWeekly: boolean }) {
  assertPlainText(`${input.title}\n${input.body}`);
  const id = newId();
  await db.transaction(async (tx) => {
    await assertKillSwitchOff(tx);
    const [group] = await tx.select({ status: communityGroups.status }).from(communityGroups).where(eq(communityGroups.id, groupId)).for('update');
    if (group?.status !== 'active') throw notFound('Group');
    if (input.isWeekly)
      await tx.update(communityPosts).set({ pinnedAt: null }).where(and(eq(communityPosts.groupId, groupId), eq(communityPosts.isWeekly, true)));
    const now = new Date();
    await tx.insert(communityPosts).values({
      id,
      groupId,
      authorAdminId: actor.adminId,
      kind: 'staff_thread',
      title: input.title,
      body: input.body,
      status: 'visible',
      flags: [],
      isWeekly: input.isWeekly,
      pinnedAt: now,
      lastActivityAt: now,
      createdAt: now,
    });
    await audit(tx, actor, 'thread.create', { targetType: 'post', targetId: id, details: { groupId, isWeekly: input.isWeekly } });
  });
  return { id };
}

export async function pinPost(actor: Actor, postId: string, pinned: boolean) {
  await db.transaction(async (tx) => {
    const [post] = await tx.select().from(communityPosts).where(eq(communityPosts.id, postId)).for('update');
    if (!post || post.status !== 'visible') throw notFound('Post');
    if (post.kind !== 'staff_thread' && post.kind !== 'session') throw conflict('NOT_PINNABLE', 'Only staff threads and doctor sessions can be pinned');
    await tx.update(communityPosts).set({ pinnedAt: pinned ? new Date() : null }).where(eq(communityPosts.id, postId));
    await audit(tx, actor, pinned ? 'post.pin' : 'post.unpin', { targetType: 'post', targetId: postId });
  });
  return { isPinned: pinned };
}

/** A reply from the team on any thread; shown as "Mama Cares team". */
export async function staffReply(actor: Actor, postId: string, body: string) {
  const { id, post } = await db.transaction(async (tx) => {
    await assertKillSwitchOff(tx);
    const [row] = await tx.select().from(communityPosts).where(eq(communityPosts.id, postId)).for('update');
    if (!row || row.status !== 'visible') throw notFound('Post');
    const replyId = await insertTeamReply(tx, { postId, body, authorKind: 'staff', authorAdminId: actor.adminId });
    await audit(tx, actor, 'thread.reply', { targetType: 'reply', targetId: replyId, details: { postId } });
    return { id: replyId, post: row };
  });
  await notifyReply(post, null);
  return { id };
}

export async function groupPosts(groupId: string, pagination: Pagination) {
  const rows = await db
    .select({
      id: communityPosts.id,
      kind: communityPosts.kind,
      title: communityPosts.title,
      body: communityPosts.body,
      status: communityPosts.status,
      pinnedAt: communityPosts.pinnedAt,
      replyCount: communityPosts.replyCount,
      createdAt: communityPosts.createdAt,
      authorName: communityProfiles.displayName,
    })
    .from(communityPosts)
    .leftJoin(communityProfiles, eq(communityProfiles.userId, communityPosts.authorUserId))
    .where(and(eq(communityPosts.groupId, groupId), inArray(communityPosts.status, ['visible', 'held', 'hidden'])))
    .orderBy(desc(communityPosts.createdAt), desc(communityPosts.id))
    .limit(pagination.limit)
    .offset(pagination.offset);
  return page(
    // Members' posts have no title: the list shows how they start.
    rows.map(({ pinnedAt, body, ...r }) => ({ ...r, title: r.title || (body.length > 90 ? `${body.slice(0, 90).trimEnd()}…` : body), isPinned: Boolean(pinnedAt) })),
    pagination,
  );
}

/** The whole thread with every status, so a moderator can judge an item in context. Deleted text is not shown. */
export async function thread(postId: string) {
  const [row] = await db
    .select({ post: communityPosts, authorName: communityProfiles.displayName, groupName: communityGroups.name })
    .from(communityPosts)
    .innerJoin(communityGroups, eq(communityGroups.id, communityPosts.groupId))
    .leftJoin(communityProfiles, eq(communityProfiles.userId, communityPosts.authorUserId))
    .where(eq(communityPosts.id, postId));
  if (!row) throw notFound('Post');
  const replies = await db
    .select({ reply: communityReplies, authorName: communityProfiles.displayName })
    .from(communityReplies)
    .leftJoin(communityProfiles, eq(communityProfiles.userId, communityReplies.authorUserId))
    .where(eq(communityReplies.postId, postId))
    .orderBy(asc(communityReplies.createdAt))
    .limit(500);
  const p = row.post;
  const [postMedia, replyMedia] = await Promise.all([mediaForModerators('post', [p.id]), mediaForModerators('reply', replies.map((r) => r.reply.id))]);
  return {
    id: p.id,
    groupId: p.groupId,
    groupName: row.groupName,
    kind: p.kind,
    title: p.title,
    body: p.status === 'deleted' ? '' : p.body,
    images: postMedia.get(p.id) ?? [],
    status: p.status,
    isPinned: Boolean(p.pinnedAt),
    authorUserId: p.authorUserId,
    authorName: p.authorUserId ? (row.authorName ?? 'Member') : 'Mama Cares team',
    createdAt: p.createdAt,
    replies: replies.map(({ reply: r, authorName }) => ({
      id: r.id,
      parentId: r.parentId,
      depth: r.depth,
      body: r.status === 'deleted' ? '' : r.body,
      images: replyMedia.get(r.id) ?? [],
      status: r.status,
      authorUserId: r.authorKind === 'member' ? r.authorUserId : null,
      authorName: r.authorKind === 'member' ? (authorName ?? 'Member') : r.authorKind === 'doctor' || r.onBehalfOfDoctorId ? 'Doctor' : 'Mama Cares team',
      isPinned: Boolean(r.pinnedAt),
      createdAt: r.createdAt,
    })),
  };
}

// ─── Staff and roster ────────────────────────────────────────────────────────

async function staffIds() {
  const { items } = await listStaff();
  return new Set(items.filter((s) => s.communityRole).map((s) => s.id));
}

/** Every admin whose role can open the community section, with their community role. Full admins are always leads. */
export async function listStaff() {
  const rows = await db
    .select({ id: admins.id, name: admins.name, email: admins.email, adminRole: admins.role, role: communityStaff.role })
    .from(admins)
    .leftJoin(communityStaff, eq(communityStaff.adminId, admins.id))
    .where(eq(admins.status, 'active'))
    .orderBy(asc(admins.name));
  return {
    items: rows
      .filter((r) => can(r.adminRole, 'community', 'manage'))
      .map((r) => ({
        id: r.id,
        name: r.name,
        email: r.email,
        communityRole: r.adminRole === 'admin' ? ('lead' as const) : r.role,
        isFullAdmin: r.adminRole === 'admin',
      })),
  };
}

export async function setStaffRole(actor: Actor, adminId: string, role: StaffRole | null, reason: string) {
  assertLead(actor);
  const member = (await listStaff()).items.find((s) => s.id === adminId);
  if (!member) throw notFound('Staff member');
  if (member.isFullAdmin) throw conflict('FULL_ADMIN', 'Full admins are always community leads');
  await db.transaction(async (tx) => {
    if (role) await tx.insert(communityStaff).values({ adminId, role, grantedByAdminId: actor.adminId }).onDuplicateKeyUpdate({ set: { role, grantedByAdminId: actor.adminId } });
    else {
      await tx.delete(communityStaff).where(eq(communityStaff.adminId, adminId));
      await tx.delete(communityGroupModerators).where(eq(communityGroupModerators.adminId, adminId));
      await tx.delete(communityModeratorRoster).where(and(eq(communityModeratorRoster.adminId, adminId), gt(communityModeratorRoster.endsAt, new Date())));
    }
    await audit(tx, actor, 'staff.role', { targetType: 'admin', targetId: adminId, reason, details: { before: member.communityRole, after: role } });
  });
}

export async function listRoster(from: Date, to: Date) {
  const rows = await db
    .select({ id: communityModeratorRoster.id, adminId: admins.id, name: admins.name, startsAt: communityModeratorRoster.startsAt, endsAt: communityModeratorRoster.endsAt })
    .from(communityModeratorRoster)
    .innerJoin(admins, eq(admins.id, communityModeratorRoster.adminId))
    .where(and(lt(communityModeratorRoster.startsAt, to), gt(communityModeratorRoster.endsAt, from)))
    .orderBy(asc(communityModeratorRoster.startsAt), asc(communityModeratorRoster.id))
    .limit(500);
  return { items: rows };
}

export async function addShift(actor: Actor, input: { adminId: string; startsAt: Date; endsAt: Date }) {
  assertLead(actor);
  if (input.endsAt <= input.startsAt) throw unprocessable('BAD_TIMES', 'The end must be after the start');
  if (input.endsAt.getTime() - input.startsAt.getTime() > 7 * 86_400_000) throw unprocessable('BAD_TIMES', 'A shift can last up to 7 days');
  if (!(await staffIds()).has(input.adminId)) throw unprocessable('NOT_COMMUNITY_STAFF', 'Give them a community role first');
  const id = newId();
  await db.transaction(async (tx) => {
    await tx.insert(communityModeratorRoster).values({ id, ...input, createdByAdminId: actor.adminId });
    await audit(tx, actor, 'roster.add', { targetType: 'admin', targetId: input.adminId, details: { startsAt: input.startsAt, endsAt: input.endsAt } });
  });
  return { id };
}

export async function removeShift(actor: Actor, id: string) {
  assertLead(actor);
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(communityModeratorRoster).where(eq(communityModeratorRoster.id, id)).for('update');
    if (!row) throw notFound('Shift');
    await tx.delete(communityModeratorRoster).where(eq(communityModeratorRoster.id, id));
    await audit(tx, actor, 'roster.remove', { targetType: 'admin', targetId: row.adminId, details: { startsAt: row.startsAt, endsAt: row.endsAt } });
  });
}

/** Doctors who can run a session or take an escalation. */
export async function doctorsToChoose() {
  const rows = await db
    .select({ id: users.id, firstName: users.firstName, lastName: users.lastName })
    .from(users)
    .where(eq(users.role, 'doctor'))
    .orderBy(asc(users.firstName), asc(users.lastName))
    .limit(500);
  return { items: rows.map((d) => ({ id: d.id, name: `Dr. ${d.firstName} ${d.lastName}`.trim() })) };
}
