import { and, count, eq, gte, gt, isNull, or } from 'drizzle-orm';
import { db, type Executor, type Tx } from '../../db/client.js';
import {
  communityAcceptedRules,
  communityAppeals,
  communityBlocks,
  communityGroupMemberships,
  communityGroups,
  communityPhoneVerifications,
  communityPosts,
  communityProfiles,
  communityReplies,
  communityReports,
  communitySessionQuestions,
  communitySuspensions,
  communityVotes,
  maternalPregnancies,
  users,
} from '../../db/schema/index.js';
import { AppError, forbidden, notFound, unprocessable } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { PREGNANCY_LENGTH_DAYS } from '../maternal/maternal.clinical-config.js';
import { COMMUNITY_CONFIG } from './community.config.js';
import { assertPostingOpen, getCommunityFlags, postingClosedBy } from './community.flags.js';
import { phoneRequired } from './community.phone.js';
import { hasLink, screen } from './community.screening.js';

/** Who may do what. Every rule here is checked on the server for every request. */

export type CommunityGroup = typeof communityGroups.$inferSelect;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// ─── Profile ─────────────────────────────────────────────────────────────────

/** Her community profile, created the first time she opens the community. */
export async function ensureProfile(userId: string) {
  const [existing] = await db.select().from(communityProfiles).where(eq(communityProfiles.userId, userId));
  if (existing) return existing;
  const [user] = await db.select({ firstName: users.firstName }).from(users).where(eq(users.id, userId));
  if (!user) throw notFound('Account');
  await db
    .insert(communityProfiles)
    .values({ userId, memberId: newId(), displayName: user.firstName.trim().slice(0, 40) || 'Member' })
    .onDuplicateKeyUpdate({ set: { userId } });
  const [created] = await db.select().from(communityProfiles).where(eq(communityProfiles.userId, userId));
  return created!;
}

export async function setDisplayName(userId: string, displayName: string) {
  const result = await screen(displayName);
  if (result.flags.length || hasLink(displayName)) throw unprocessable('NAME_NOT_ALLOWED', 'Please choose a different name');
  await ensureProfile(userId);
  await db.update(communityProfiles).set({ displayName }).where(eq(communityProfiles.userId, userId));
}

export async function userIdForMember(memberId: string) {
  const [row] = await db.select({ userId: communityProfiles.userId }).from(communityProfiles).where(eq(communityProfiles.memberId, memberId));
  if (!row) throw notFound('Member');
  return row.userId;
}

export async function acceptRules(userId: string, version: string, displayName?: string) {
  if (version !== COMMUNITY_CONFIG.rules.version) throw unprocessable('RULES_CHANGED', 'The rules have changed. Please read them again.');
  if (displayName) await setDisplayName(userId, displayName);
  else await ensureProfile(userId);
  await db
    .insert(communityAcceptedRules)
    .values({ id: newId(), userId, version, acceptedAt: new Date() })
    .onDuplicateKeyUpdate({ set: { version } });
}

// ─── Standing ────────────────────────────────────────────────────────────────

export async function activeSuspension(userId: string, executor: Executor = db, now = new Date()) {
  const [row] = await executor
    .select()
    .from(communitySuspensions)
    .where(
      and(
        eq(communitySuspensions.userId, userId),
        isNull(communitySuspensions.liftedAt),
        or(isNull(communitySuspensions.endsAt), gt(communitySuspensions.endsAt, now)),
      ),
    )
    .limit(1);
  return row ?? null;
}

async function standing(userId: string, executor: Executor = db, now = new Date()) {
  const [user] = await executor.select({ createdAt: users.createdAt }).from(users).where(eq(users.id, userId));
  if (!user) throw notFound('Account');
  const [phone] = await executor
    .select({ verifiedPhone: communityPhoneVerifications.verifiedPhone })
    .from(communityPhoneVerifications)
    .where(eq(communityPhoneVerifications.userId, userId));
  const [rules] = await executor
    .select({ id: communityAcceptedRules.id })
    .from(communityAcceptedRules)
    .where(and(eq(communityAcceptedRules.userId, userId), eq(communityAcceptedRules.version, COMMUNITY_CONFIG.rules.version)));
  const waitUntil = new Date(user.createdAt.getTime() + COMMUNITY_CONFIG.waitingPeriodHours * HOUR);
  return {
    suspension: await activeSuspension(userId, executor, now),
    rulesAccepted: Boolean(rules),
    phone: phone?.verifiedPhone ?? null,
    waitUntil: waitUntil > now ? waitUntil : null,
  };
}

/** `edit` needs everything posting does, but uses up nothing. */
export type MemberAction = 'join' | 'post' | 'reply' | 'vote' | 'question' | 'edit';

/**
 * Locks her profile row (so two requests at once can't both slip under a
 * limit) and checks every condition for writing. Call inside the transaction
 * that writes.
 */
export async function assertMayWrite(tx: Tx, userId: string, action: MemberAction, now = new Date()) {
  await tx.select({ userId: communityProfiles.userId }).from(communityProfiles).where(eq(communityProfiles.userId, userId)).for('update');
  if (action !== 'join') await assertPostingOpen(tx);
  const s = await standing(userId, tx, now);
  if (s.suspension) throw forbidden('Your community access is suspended', 'SUSPENDED');
  if (!s.rulesAccepted) throw forbidden('Please read and accept the community rules first', 'RULES_NOT_ACCEPTED');
  if (s.waitUntil)
    throw new AppError(403, 'WAITING_PERIOD', 'New accounts can read straight away, and join in after a short wait.', { until: s.waitUntil });
  if (action !== 'join' && action !== 'vote' && !s.phone && phoneRequired()) throw forbidden('Please confirm your phone number before posting', 'PHONE_NOT_VERIFIED');
  if (action !== 'join' && action !== 'edit') await assertUnderLimit(tx, userId, action, now);
}

async function assertUnderLimit(tx: Tx, userId: string, action: 'post' | 'reply' | 'vote' | 'question' | 'report', now: Date) {
  const since = new Date(now.getTime() - DAY);
  const L = COMMUNITY_CONFIG.rateLimits;
  // Deleted posts and replies still count, so deleting does not reset the limit.
  const [used, limit] = await {
    post: async () =>
      [(await tx.select({ n: count() }).from(communityPosts).where(and(eq(communityPosts.authorUserId, userId), gte(communityPosts.createdAt, since))))[0]!.n, L.posts] as const,
    reply: async () =>
      [(await tx.select({ n: count() }).from(communityReplies).where(and(eq(communityReplies.authorUserId, userId), gte(communityReplies.createdAt, since))))[0]!.n, L.replies] as const,
    vote: async () =>
      [(await tx.select({ n: count() }).from(communityVotes).where(and(eq(communityVotes.userId, userId), gte(communityVotes.updatedAt, since))))[0]!.n, L.votes] as const,
    question: async () =>
      [(await tx.select({ n: count() }).from(communitySessionQuestions).where(and(eq(communitySessionQuestions.userId, userId), gte(communitySessionQuestions.createdAt, since))))[0]!.n, L.questions] as const,
    report: async () =>
      [(await tx.select({ n: count() }).from(communityReports).where(and(eq(communityReports.reporterUserId, userId), gte(communityReports.createdAt, since))))[0]!.n, L.reports] as const,
  }[action]();
  if (used >= limit) throw new AppError(429, 'DAILY_LIMIT', "You've reached today's limit. Please come back tomorrow.", { limit });
}

export const assertMayReport = async (tx: Tx, userId: string) => {
  await tx.select({ userId: communityProfiles.userId }).from(communityProfiles).where(eq(communityProfiles.userId, userId)).for('update');
  await assertUnderLimit(tx, userId, 'report', new Date());
};

// ─── Groups and blocks ───────────────────────────────────────────────────────

export async function membershipOf(userId: string, groupId: string, executor: Executor = db) {
  const [row] = await executor
    .select()
    .from(communityGroupMemberships)
    .where(and(eq(communityGroupMemberships.groupId, groupId), eq(communityGroupMemberships.userId, userId)));
  return row ?? null;
}

/** The group, if she may read it: public, or one she has joined. */
export async function readableGroup(userId: string, groupId: string) {
  const [group] = await db.select().from(communityGroups).where(eq(communityGroups.id, groupId));
  if (!group || group.status !== 'active') throw notFound('Group');
  const membership = await membershipOf(userId, groupId);
  const isMember = membership?.status === 'active';
  if (group.visibility !== 'public' && !isMember) throw forbidden('Join this group to see its posts', 'NOT_A_MEMBER');
  return { group, membership, isMember };
}

export async function assertMember(userId: string, groupId: string, executor: Executor = db) {
  const [group] = await executor.select({ status: communityGroups.status }).from(communityGroups).where(eq(communityGroups.id, groupId));
  if (!group || group.status !== 'active') throw notFound('Group');
  if ((await membershipOf(userId, groupId, executor))?.status !== 'active') throw forbidden('Join this group first', 'NOT_A_MEMBER');
}

/** People she blocked, and people who blocked her: neither sees the other. */
export async function hiddenUserIds(userId: string): Promise<Set<string>> {
  const rows = await db
    .select()
    .from(communityBlocks)
    .where(or(eq(communityBlocks.userId, userId), eq(communityBlocks.blockedUserId, userId)));
  return new Set(rows.map((r) => (r.userId === userId ? r.blockedUserId : r.userId)));
}

export async function listBlocks(userId: string) {
  const rows = await db
    .select({ memberId: communityProfiles.memberId, displayName: communityProfiles.displayName, createdAt: communityBlocks.createdAt })
    .from(communityBlocks)
    .innerJoin(communityProfiles, eq(communityProfiles.userId, communityBlocks.blockedUserId))
    .where(eq(communityBlocks.userId, userId));
  return { items: rows };
}

export async function block(userId: string, memberId: string) {
  const blockedUserId = await userIdForMember(memberId);
  if (blockedUserId === userId) throw unprocessable('OWN_ACCOUNT', "You can't block yourself");
  await db.insert(communityBlocks).values({ id: newId(), userId, blockedUserId }).onDuplicateKeyUpdate({ set: { userId } });
}

export async function unblock(userId: string, memberId: string) {
  const blockedUserId = await userIdForMember(memberId);
  await db.delete(communityBlocks).where(and(eq(communityBlocks.userId, userId), eq(communityBlocks.blockedUserId, blockedUserId)));
}

// ─── Her own state, for the app ──────────────────────────────────────────────

/** Completed weeks of pregnancy from her own profile, or null. Only ever returned to her. */
export async function myPregnancyWeek(userId: string, now = new Date()): Promise<number | null> {
  const [p] = await db
    .select({ lmpDate: maternalPregnancies.lmpDate, dueDate: maternalPregnancies.dueDate })
    .from(maternalPregnancies)
    .where(and(eq(maternalPregnancies.userId, userId), eq(maternalPregnancies.status, 'active')))
    .limit(1);
  if (!p || (!p.lmpDate && !p.dueDate)) return null;
  const start = p.lmpDate
    ? Date.parse(`${p.lmpDate}T00:00:00Z`)
    : Date.parse(`${p.dueDate}T00:00:00Z`) - PREGNANCY_LENGTH_DAYS * DAY;
  const week = Math.floor((now.getTime() - start) / (7 * DAY));
  return week >= 1 && week <= 42 ? week : null;
}

export async function myState(userId: string) {
  const profile = await ensureProfile(userId);
  const [s, flags, week] = await Promise.all([standing(userId), getCommunityFlags(), myPregnancyWeek(userId)]);
  const closedBy = await postingClosedBy(flags);
  const [appeal] = s.suspension
    ? await db
        .select({ status: communityAppeals.status, reviewReason: communityAppeals.reviewReason })
        .from(communityAppeals)
        .where(eq(communityAppeals.suspensionId, s.suspension.id))
    : [];
  return {
    memberId: profile.memberId,
    displayName: profile.displayName,
    rulesVersion: COMMUNITY_CONFIG.rules.version,
    rulesAccepted: s.rulesAccepted,
    // True when no check is needed, so the app doesn't ask for one.
    phoneVerified: Boolean(s.phone) || !phoneRequired(),
    phoneEnding: s.phone ? s.phone.slice(-4) : null,
    waitUntil: s.waitUntil,
    postingOpen: closedBy === null,
    suspension: s.suspension ? { reason: s.suspension.reason, endsAt: s.suspension.endsAt, appeal: appeal ?? null } : null,
    milestoneWeek: week,
  };
}

/** One appeal per suspension. */
export async function appeal(userId: string, body: string) {
  return db.transaction(async (tx) => {
    const suspension = await activeSuspension(userId, tx);
    if (!suspension) throw notFound('Suspension');
    await tx.select({ id: communitySuspensions.id }).from(communitySuspensions).where(eq(communitySuspensions.id, suspension.id)).for('update');
    const [existing] = await tx
      .select({ id: communityAppeals.id })
      .from(communityAppeals)
      .where(eq(communityAppeals.suspensionId, suspension.id));
    if (existing) throw new AppError(409, 'ALREADY_APPEALED', 'You have already appealed this suspension');
    await tx.insert(communityAppeals).values({ id: newId(), suspensionId: suspension.id, userId, body });
    return { status: 'open' as const };
  });
}
