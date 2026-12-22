import { and, asc, count, desc, eq, gt, inArray, isNull, lt, max, min, or, sql } from 'drizzle-orm';
import { env } from '../../config/env.js';
import { db, type Tx } from '../../db/client.js';
import {
  communityAppeals,
  communityEscalations,
  communityGroupMemberships,
  communityGroups,
  communityModerationActions,
  communityPosts,
  communityProfiles,
  communityReplies,
  communityReports,
  communitySessionQuestions,
  communitySuspensions,
  users,
  type CommunityModerationAction,
  type CommunityTargetType,
} from '../../db/schema/index.js';
import { mailer } from '../../integrations/mailer.js';
import { conflict, forbidden, notFound, unprocessable } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import { page, type Pagination } from '../../lib/pagination.js';
import { activeSuspension } from './community.access.js';
import { audit, type Actor } from './community.audit.js';
import { COMMUNITY_CONFIG } from './community.config.js';
import { mediaForModerators, type MediaView } from './community.media.js';
import { notifyMembers } from './community.notify.js';
import { doctorName, setContentStatus } from './community.posts.js';

/** The moderation queue, decisions, appeals and escalations. Every decision has a reason and is logged. */

// ─── Looking at an item ──────────────────────────────────────────────────────

interface Target {
  type: CommunityTargetType;
  id: string;
  userId: string | null;
  groupId: string | null;
  postId: string | null;
  /** Post and reply status, question status, or null for a person. */
  status: string | null;
  title: string | null;
  body: string | null;
  createdAt: Date | null;
  /** Photos on a reported post or reply. */
  images?: MediaView[];
}

async function loadTargets(refs: Array<{ type: CommunityTargetType; id: string }>): Promise<Map<string, Target>> {
  const idsOf = (type: CommunityTargetType) => [...new Set(refs.filter((r) => r.type === type).map((r) => r.id))];
  const [postIds, replyIds, questionIds] = [idsOf('post'), idsOf('reply'), idsOf('question')];
  const [posts, replies, questions] = await Promise.all([
    postIds.length ? db.select().from(communityPosts).where(inArray(communityPosts.id, postIds)) : [],
    replyIds.length
      ? db
          .select({ reply: communityReplies, groupId: communityPosts.groupId, title: communityPosts.title })
          .from(communityReplies)
          .innerJoin(communityPosts, eq(communityPosts.id, communityReplies.postId))
          .where(inArray(communityReplies.id, replyIds))
      : [],
    questionIds.length
      ? db
          .select({ question: communitySessionQuestions, groupId: communityPosts.groupId, title: communityPosts.title, postId: communityPosts.id })
          .from(communitySessionQuestions)
          .innerJoin(communityPosts, eq(communityPosts.sessionId, communitySessionQuestions.sessionId))
          .where(inArray(communitySessionQuestions.id, questionIds))
      : [],
  ]);
  const all: Target[] = [
    ...posts.map((p) => ({ type: 'post' as const, id: p.id, userId: p.authorUserId, groupId: p.groupId, postId: p.id, status: p.status, title: p.title || null, body: p.body, createdAt: p.createdAt })),
    ...replies.map(({ reply: r, groupId, title }) => ({ type: 'reply' as const, id: r.id, userId: r.authorUserId, groupId, postId: r.postId, status: r.status, title: title || null, body: r.body, createdAt: r.createdAt })),
    ...questions.map(({ question: q, groupId, title, postId }) => ({ type: 'question' as const, id: q.id, userId: q.userId, groupId, postId, status: q.status, title, body: q.body, createdAt: q.createdAt })),
    ...idsOf('user').map((id) => ({ type: 'user' as const, id, userId: id, groupId: null, postId: null, status: null, title: null, body: null, createdAt: null })),
  ];
  const [postMedia, replyMedia] = await Promise.all([mediaForModerators('post', postIds), mediaForModerators('reply', replyIds)]);
  for (const t of all) t.images = (t.type === 'post' ? postMedia.get(t.id) : t.type === 'reply' ? replyMedia.get(t.id) : undefined) ?? [];
  return new Map(all.map((t) => [`${t.type}:${t.id}`, t]));
}

async function people(userIds: Array<string | null>) {
  const ids = [...new Set(userIds.filter((v): v is string => Boolean(v)))];
  if (!ids.length) return new Map<string, { userId: string; displayName: string; warnings: number; isSuspended: boolean }>();
  const [profiles, warnings, suspended] = await Promise.all([
    db.select().from(communityProfiles).where(inArray(communityProfiles.userId, ids)),
    db
      .select({ userId: communityModerationActions.targetUserId, n: count() })
      .from(communityModerationActions)
      .where(and(inArray(communityModerationActions.targetUserId, ids), eq(communityModerationActions.action, 'warn')))
      .groupBy(communityModerationActions.targetUserId),
    db
      .select({ userId: communitySuspensions.userId })
      .from(communitySuspensions)
      .where(and(inArray(communitySuspensions.userId, ids), isNull(communitySuspensions.liftedAt), or(isNull(communitySuspensions.endsAt), gt(communitySuspensions.endsAt, new Date())))),
  ]);
  const warned = new Map(warnings.map((w) => [w.userId, w.n]));
  const out = new Set(suspended.map((s) => s.userId));
  return new Map(
    profiles.map((p) => [p.userId, { userId: p.userId, displayName: p.displayName, warnings: warned.get(p.userId) ?? 0, isSuspended: out.has(p.userId) }]),
  );
}

async function groupNames(ids: Array<string | null>) {
  const wanted = [...new Set(ids.filter((v): v is string => Boolean(v)))];
  if (!wanted.length) return new Map<string, string>();
  const rows = await db.select({ id: communityGroups.id, name: communityGroups.name }).from(communityGroups).where(inArray(communityGroups.id, wanted));
  return new Map(rows.map((r) => [r.id, r.name]));
}

// ─── Queue ───────────────────────────────────────────────────────────────────

/** Open reports grouped by item: urgent first, then by when they are due. */
export async function queue(filters: { groupId?: string; source?: 'member' | 'system'; urgent?: boolean }, pagination: Pagination) {
  const urgent = max(communityReports.isUrgent);
  const groups = await db
    .select({
      type: communityReports.targetType,
      id: communityReports.targetId,
      urgent,
      dueAt: min(communityReports.dueAt),
      firstAt: min(communityReports.createdAt),
      n: count(),
    })
    .from(communityReports)
    .where(
      and(
        eq(communityReports.status, 'open'),
        filters.groupId ? eq(communityReports.groupId, filters.groupId) : undefined,
        filters.source ? eq(communityReports.source, filters.source) : undefined,
        filters.urgent ? eq(communityReports.isUrgent, true) : undefined,
      ),
    )
    .groupBy(communityReports.targetType, communityReports.targetId)
    .orderBy(desc(urgent), asc(min(communityReports.dueAt)), asc(communityReports.targetId))
    .limit(pagination.limit)
    .offset(pagination.offset);
  if (!groups.length) return page([], pagination);
  const [targets, reports] = await Promise.all([
    loadTargets(groups),
    db
      .select()
      .from(communityReports)
      .where(and(eq(communityReports.status, 'open'), inArray(communityReports.targetId, groups.map((g) => g.id))))
      .orderBy(asc(communityReports.createdAt)),
  ]);
  const [authors, names] = await Promise.all([
    people([...[...targets.values()].map((t) => t.userId), ...reports.map((r) => r.reporterUserId)]),
    groupNames([...targets.values()].map((t) => t.groupId)),
  ]);
  const now = new Date();
  const items = groups.map((g) => {
    const t = targets.get(`${g.type}:${g.id}`);
    const own = reports.filter((r) => r.targetType === g.type && r.targetId === g.id);
    return {
      targetType: g.type,
      targetId: g.id,
      status: t?.status ?? null,
      title: t?.title ?? null,
      body: t?.body ?? null,
      images: t?.images ?? [],
      postId: t?.postId ?? null,
      groupId: t?.groupId ?? null,
      groupName: (t?.groupId && names.get(t.groupId)) || null,
      author: (t?.userId && authors.get(t.userId)) || null,
      postedAt: t?.createdAt ?? null,
      isUrgent: own.some((r) => r.isUrgent),
      dueAt: g.dueAt,
      isOverdue: Boolean(g.dueAt && g.dueAt < now),
      reportCount: g.n,
      reports: own.map((r) => ({
        id: r.id,
        source: r.source,
        reason: r.reason,
        note: r.note,
        reporterName: (r.reporterUserId && authors.get(r.reporterUserId)?.displayName) || null,
        createdAt: r.createdAt,
      })),
    };
  });
  return page(items, pagination);
}

/** What was decided about a person or an item before. */
export async function history(filters: { targetId?: string; userId?: string }, pagination: Pagination) {
  const rows = await db
    .select()
    .from(communityModerationActions)
    .where(
      and(
        filters.targetId ? eq(communityModerationActions.targetId, filters.targetId) : undefined,
        filters.userId ? eq(communityModerationActions.targetUserId, filters.userId) : undefined,
      ),
    )
    .orderBy(desc(communityModerationActions.createdAt), desc(communityModerationActions.id))
    .limit(pagination.limit)
    .offset(pagination.offset);
  return page(rows, pagination);
}

export async function queueCounts() {
  const now = new Date();
  const [open] = await db
    .select({
      items: sql<number>`COUNT(DISTINCT ${communityReports.targetType}, ${communityReports.targetId})`,
      urgent: sql<number>`COUNT(DISTINCT IF(${communityReports.isUrgent}, ${communityReports.targetId}, NULL))`,
      overdue: sql<number>`COUNT(DISTINCT IF(${lt(communityReports.dueAt, now)}, ${communityReports.targetId}, NULL))`,
    })
    .from(communityReports)
    .where(eq(communityReports.status, 'open'));
  const n = async (q: Promise<Array<{ n: number }>>) => (await q)[0]?.n ?? 0;
  const [appeals, questions, requests, escalations] = await Promise.all([
    n(db.select({ n: count() }).from(communityAppeals).where(eq(communityAppeals.status, 'open'))),
    n(db.select({ n: count() }).from(communitySessionQuestions).where(eq(communitySessionQuestions.status, 'pending'))),
    n(db.select({ n: count() }).from(communityGroupMemberships).where(eq(communityGroupMemberships.status, 'requested'))),
    n(db.select({ n: count() }).from(communityEscalations).where(eq(communityEscalations.status, 'open'))),
  ]);
  return {
    queue: Number(open?.items ?? 0),
    urgent: Number(open?.urgent ?? 0),
    overdue: Number(open?.overdue ?? 0),
    appeals,
    questions,
    joinRequests: requests,
    escalations,
  };
}

// ─── Decisions ───────────────────────────────────────────────────────────────

export interface ActionInput {
  targetType: CommunityTargetType;
  targetId: string;
  action: CommunityModerationAction;
  reason: string;
  /** Suspend only. Without it the suspension lasts until lifted. */
  durationDays?: number;
  /** escalate_clinical only. */
  doctorId?: string;
  /** remove_from_group for a person; otherwise the item's own group. */
  groupId?: string;
  /** With warn, remove, suspend or escalate: hide the post or reply too. */
  alsoHide?: boolean;
}

const needsPerson = new Set<CommunityModerationAction>(['warn', 'remove_from_group', 'suspend', 'lift_suspension']);
const thing = { post: 'post', reply: 'reply', question: 'question', user: 'account' } as const;

export async function act(actor: Actor, input: ActionInput) {
  const target = (await loadTargets([{ type: input.targetType, id: input.targetId }])).get(`${input.targetType}:${input.targetId}`);
  if (!target) throw notFound('Item');
  const userId = target.userId;
  const groupId = target.groupId ?? input.groupId ?? null;
  const what = thing[input.targetType];
  if (needsPerson.has(input.action) && !userId) throw unprocessable('NO_AUTHOR', 'This was not posted by a member');
  if (input.targetType === 'user' && ['hide', 'restore'].includes(input.action)) throw unprocessable('NOT_CONTENT', 'Choose a post or reply to hide or restore');
  if (input.targetType === 'user') {
    const [known] = await db.select({ userId: communityProfiles.userId }).from(communityProfiles).where(eq(communityProfiles.userId, input.targetId));
    if (!known) throw notFound('Member');
  }
  const after: Array<() => Promise<void> | void> = [];
  const tell = (title: string, body: string, pushBody: string, kind: 'moderation' | 'appeal' = 'moderation') => {
    if (userId) after.push(() => notifyMembers([userId], { kind, title, body, pushBody, postId: input.targetType === 'post' || input.targetType === 'reply' ? target.postId : null }));
  };
  const PUSH = 'A moderator made a decision about your community account. Open the app to see it.';

  const actionId = await db.transaction(async (tx) => {
    const log = async (action: CommunityModerationAction, details?: Record<string, unknown>) => {
      const id = newId();
      await tx.insert(communityModerationActions).values({
        id,
        adminId: actor.adminId,
        action,
        targetType: input.targetType,
        targetId: input.targetId,
        targetUserId: userId,
        groupId,
        reason: input.reason,
        details: details ?? null,
        createdAt: new Date(),
      });
      await audit(tx, actor, `moderation.${action}`, { targetType: input.targetType, targetId: input.targetId, reason: input.reason, details: { targetUserId: userId, groupId, ...details } });
      return id;
    };
    const hide = async () => {
      if (input.targetType === 'question') {
        await tx
          .update(communitySessionQuestions)
          .set({ status: 'rejected', reviewedByAdminId: actor.adminId, reviewReason: input.reason, reviewedAt: new Date() })
          .where(eq(communitySessionQuestions.id, input.targetId));
        return;
      }
      await setContentStatus(tx, input.targetType as 'post' | 'reply', input.targetId, 'hidden');
    };

    if (input.alsoHide && input.targetType !== 'user' && !['hide', 'restore', 'dismiss', 'lift_suspension'].includes(input.action) && !['hidden', 'deleted', 'rejected'].includes(target.status ?? '')) {
      await hide();
      await log('hide');
    }

    let details: Record<string, unknown> | undefined;
    switch (input.action) {
      case 'hide':
        await hide();
        tell(`Your ${what} was hidden`, `A moderator hid your ${what}. Reason: ${input.reason}`, PUSH);
        break;
      case 'restore': {
        if (input.targetType === 'question') throw unprocessable('USE_SESSION', 'Approve questions from the doctor session');
        const { was, afterCommit } = await setContentStatus(tx, input.targetType as 'post' | 'reply', input.targetId, 'visible');
        after.push(afterCommit);
        details = { was };
        tell(`Your ${what} is visible`, was === 'held' ? `A moderator checked your ${what} and it is now visible.` : `A moderator put your ${what} back.`, PUSH);
        break;
      }
      case 'dismiss':
        if (target.status === 'held') throw conflict('STILL_HELD', 'This is waiting for a decision: restore it or hide it');
        break;
      case 'warn':
        tell('A warning from the moderators', `Reason: ${input.reason}`, PUSH);
        break;
      case 'remove_from_group': {
        if (!groupId) throw unprocessable('GROUP_REQUIRED', 'Choose the group to remove them from');
        const removed = await tx
          .update(communityGroupMemberships)
          .set({ status: 'removed', mutedAt: null })
          .where(
            and(
              eq(communityGroupMemberships.groupId, groupId),
              eq(communityGroupMemberships.userId, userId!),
              inArray(communityGroupMemberships.status, ['active', 'requested', 'left']),
            ),
          );
        if (!removed[0].affectedRows) throw conflict('NO_CHANGE', 'They are not in this group');
        tell('You were removed from a group', `Reason: ${input.reason}`, PUSH);
        break;
      }
      case 'suspend': {
        await lockMember(tx, userId!);
        if (await activeSuspension(userId!, tx)) throw conflict('ALREADY_SUSPENDED', 'They are already suspended');
        const endsAt = input.durationDays ? new Date(Date.now() + input.durationDays * 86_400_000) : null;
        await tx.insert(communitySuspensions).values({ id: newId(), userId: userId!, adminId: actor.adminId, reason: input.reason, endsAt, createdAt: new Date() });
        details = { endsAt };
        tell('Your community access is suspended', `You can still read. Reason: ${input.reason}. You can appeal once, and a different moderator will look at it.`, PUSH);
        break;
      }
      case 'lift_suspension': {
        await lockMember(tx, userId!);
        const active = await activeSuspension(userId!, tx);
        if (!active) throw conflict('NO_CHANGE', 'They are not suspended');
        await tx.update(communitySuspensions).set({ liftedAt: new Date() }).where(eq(communitySuspensions.id, active.id));
        // An open appeal has got what it asked for.
        await tx
          .update(communityAppeals)
          .set({ status: 'overturned', reviewerAdminId: actor.adminId, reviewReason: input.reason, decidedAt: new Date() })
          .where(and(eq(communityAppeals.suspensionId, active.id), eq(communityAppeals.status, 'open')));
        tell('Your suspension was lifted', 'You can take part in the community again.', PUSH);
        break;
      }
      case 'escalate_clinical': {
        if (!input.doctorId) throw unprocessable('DOCTOR_REQUIRED', 'Choose the doctor who should look at this');
        const [doctor] = await tx.select({ role: users.role, email: users.email, firstName: users.firstName, lastName: users.lastName }).from(users).where(eq(users.id, input.doctorId));
        if (doctor?.role !== 'doctor') throw unprocessable('NOT_A_DOCTOR', 'Choose a doctor account');
        await escalate(tx, actor, input, { kind: 'clinical', doctorId: input.doctorId });
        details = { doctorId: input.doctorId, doctorName: doctorName(doctor) };
        after.push(() => emailEscalation(doctor.email, 'clinical'));
        break;
      }
      case 'escalate_legal': {
        const contact = COMMUNITY_CONFIG.legalContact;
        if (!contact) throw conflict('LEGAL_CONTACT_NOT_SET', 'No legal contact has been named yet');
        await escalate(tx, actor, input, { kind: 'legal', contactName: contact.name });
        details = { contactName: contact.name };
        after.push(() => emailEscalation(contact.email, 'legal'));
        break;
      }
    }
    const id = await log(input.action, details);

    // The item leaves the queue once decided. Escalating is not deciding, and held content still needs showing or hiding.
    const stillHeld = target.status === 'held' && !['hide', 'restore'].includes(input.action) && !input.alsoHide;
    if (!input.action.startsWith('escalate') && input.action !== 'lift_suspension' && !stillHeld)
      await tx
        .update(communityReports)
        .set({ status: 'resolved', resolvedAt: new Date(), resolvedByActionId: id })
        .where(and(eq(communityReports.targetType, input.targetType), eq(communityReports.targetId, input.targetId), eq(communityReports.status, 'open')));
    return id;
  });
  for (const run of after) await run();
  return { id: actionId, action: input.action };
}

const lockMember = (tx: Tx, userId: string) =>
  tx.select({ userId: communityProfiles.userId }).from(communityProfiles).where(eq(communityProfiles.userId, userId)).for('update');

// ─── Escalations ─────────────────────────────────────────────────────────────

async function escalate(tx: Tx, actor: Actor, input: ActionInput, to: { kind: 'clinical' | 'legal'; doctorId?: string; contactName?: string }) {
  const [open] = await tx
    .select({ id: communityEscalations.id })
    .from(communityEscalations)
    .where(
      and(
        eq(communityEscalations.targetType, input.targetType),
        eq(communityEscalations.targetId, input.targetId),
        eq(communityEscalations.kind, to.kind),
        eq(communityEscalations.status, 'open'),
      ),
    );
  if (open) throw conflict('ALREADY_ESCALATED', 'This has already been escalated');
  await tx.insert(communityEscalations).values({
    id: newId(),
    kind: to.kind,
    targetType: input.targetType,
    targetId: input.targetId,
    doctorId: to.doctorId ?? null,
    contactName: to.contactName ?? null,
    note: input.reason,
    createdByAdminId: actor.adminId,
    createdAt: new Date(),
  });
}

/** No details in the email: what was posted may be about someone's health. */
async function emailEscalation(to: string, kind: 'clinical' | 'legal') {
  try {
    await mailer.opsCommunityAlert(to, {
      subject: kind === 'clinical' ? '[Community] A clinical opinion is needed' : '[Community] A matter needs your attention',
      title: kind === 'clinical' ? 'A clinical opinion is needed' : 'A matter needs your attention',
      intro:
        kind === 'clinical'
          ? 'A Mama Cares community moderator has asked you to look at something posted in the community. Please contact the community team for the details.'
          : 'A Mama Cares community moderator has passed you a matter to handle under the legal guidance.',
      urgent: true,
      rows: [],
      link: `${env.ADMIN_URL.replace(/\/$/, '')}/community`,
      linkLabel: 'Open the community admin',
      at: new Date(),
    });
  } catch (err) {
    logger.error({ err }, 'Community escalation email failed');
  }
}

type EscalationFilter = { status?: 'open' | 'closed'; doctorId?: string };

export async function listEscalations(filter: EscalationFilter, pagination: Pagination) {
  const rows = await db
    .select({ e: communityEscalations, firstName: users.firstName, lastName: users.lastName })
    .from(communityEscalations)
    .leftJoin(users, eq(users.id, communityEscalations.doctorId))
    .where(
      and(
        filter.status ? eq(communityEscalations.status, filter.status) : undefined,
        filter.doctorId ? and(eq(communityEscalations.doctorId, filter.doctorId), eq(communityEscalations.kind, 'clinical')) : undefined,
      ),
    )
    .orderBy(desc(communityEscalations.createdAt), desc(communityEscalations.id))
    .limit(pagination.limit)
    .offset(pagination.offset);
  const targets = await loadTargets(rows.map((r) => ({ type: r.e.targetType, id: r.e.targetId })));
  return page(
    rows.map(({ e, firstName, lastName }) => {
      const t = targets.get(`${e.targetType}:${e.targetId}`);
      return {
        id: e.id,
        kind: e.kind,
        targetType: e.targetType,
        targetId: e.targetId,
        assignedTo: e.kind === 'legal' ? e.contactName : firstName ? doctorName({ firstName, lastName: lastName ?? '' }) : null,
        note: e.note,
        title: t?.title ?? null,
        body: t?.body ?? null,
        images: t?.images ?? [],
        status: e.status,
        outcome: e.outcome,
        createdAt: e.createdAt,
        closedAt: e.closedAt,
      };
    }),
    pagination,
  );
}

export async function closeEscalation(by: { actor: Actor } | { doctorId: string }, id: string, outcomeText: string) {
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(communityEscalations).where(eq(communityEscalations.id, id)).for('update');
    if (!row || ('doctorId' in by && (row.kind !== 'clinical' || row.doctorId !== by.doctorId))) throw notFound('Escalation');
    if (row.status === 'closed') throw conflict('NO_CHANGE', 'This is already closed');
    await tx.update(communityEscalations).set({ status: 'closed', outcome: outcomeText, closedAt: new Date() }).where(eq(communityEscalations.id, id));
    if ('actor' in by) await audit(tx, by.actor, 'escalation.close', { targetType: 'escalation', targetId: id, reason: outcomeText });
  });
}

// ─── Suspensions and appeals ─────────────────────────────────────────────────

export async function listSuspensions(pagination: Pagination) {
  const now = new Date();
  const rows = await db
    .select({ s: communitySuspensions, displayName: communityProfiles.displayName })
    .from(communitySuspensions)
    .leftJoin(communityProfiles, eq(communityProfiles.userId, communitySuspensions.userId))
    .where(and(isNull(communitySuspensions.liftedAt), or(isNull(communitySuspensions.endsAt), gt(communitySuspensions.endsAt, now))))
    .orderBy(desc(communitySuspensions.createdAt), desc(communitySuspensions.id))
    .limit(pagination.limit)
    .offset(pagination.offset);
  return page(
    rows.map((r) => ({ id: r.s.id, userId: r.s.userId, displayName: r.displayName ?? 'Member', reason: r.s.reason, endsAt: r.s.endsAt, createdAt: r.s.createdAt })),
    pagination,
  );
}

export async function listAppeals(actor: Actor, status: 'open' | 'decided', pagination: Pagination) {
  const rows = await db
    .select({ a: communityAppeals, s: communitySuspensions, displayName: communityProfiles.displayName })
    .from(communityAppeals)
    .innerJoin(communitySuspensions, eq(communitySuspensions.id, communityAppeals.suspensionId))
    .leftJoin(communityProfiles, eq(communityProfiles.userId, communityAppeals.userId))
    .where(status === 'open' ? eq(communityAppeals.status, 'open') : inArray(communityAppeals.status, ['upheld', 'overturned']))
    .orderBy(status === 'open' ? asc(communityAppeals.createdAt) : desc(communityAppeals.createdAt), asc(communityAppeals.id))
    .limit(pagination.limit)
    .offset(pagination.offset);
  return page(
    rows.map(({ a, s, displayName }) => ({
      id: a.id,
      userId: a.userId,
      displayName: displayName ?? 'Member',
      body: a.body,
      status: a.status,
      reviewReason: a.reviewReason,
      createdAt: a.createdAt,
      decidedAt: a.decidedAt,
      suspension: { reason: s.reason, createdAt: s.createdAt, endsAt: s.endsAt },
      /** False for the moderator who suspended them. */
      canReview: a.status === 'open' && s.adminId !== actor.adminId,
    })),
    pagination,
  );
}

/** Decided by someone other than the moderator who suspended them. */
export async function decideAppeal(actor: Actor, id: string, input: { decision: 'upheld' | 'overturned'; reason: string }) {
  const userId = await db.transaction(async (tx) => {
    const [a] = await tx.select().from(communityAppeals).where(eq(communityAppeals.id, id)).for('update');
    if (!a) throw notFound('Appeal');
    if (a.status !== 'open') throw conflict('NO_CHANGE', 'This appeal has already been decided');
    const [s] = await tx.select().from(communitySuspensions).where(eq(communitySuspensions.id, a.suspensionId)).for('update');
    if (s!.adminId === actor.adminId) throw forbidden('A different moderator must review this appeal', 'SAME_MODERATOR');
    await tx
      .update(communityAppeals)
      .set({ status: input.decision, reviewerAdminId: actor.adminId, reviewReason: input.reason, decidedAt: new Date() })
      .where(eq(communityAppeals.id, id));
    if (input.decision === 'overturned' && !s!.liftedAt) await tx.update(communitySuspensions).set({ liftedAt: new Date() }).where(eq(communitySuspensions.id, s!.id));
    await audit(tx, actor, `appeal.${input.decision}`, { targetType: 'appeal', targetId: id, reason: input.reason, details: { userId: a.userId, suspensionId: a.suspensionId } });
    return a.userId;
  });
  notifyMembers([userId], {
    kind: 'appeal',
    title: 'Your appeal was decided',
    body:
      input.decision === 'overturned'
        ? `Your suspension was lifted. ${input.reason}`
        : `A different moderator looked at your appeal and the suspension stays. Reason: ${input.reason}`,
    pushBody: 'Open the app to see the decision.',
  });
  return { status: input.decision };
}
