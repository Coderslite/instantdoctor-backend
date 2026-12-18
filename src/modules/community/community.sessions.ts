import { and, asc, count, desc, eq, gt, gte, inArray, isNotNull, isNull, lte, or } from 'drizzle-orm';
import { db, type Tx } from '../../db/client.js';
import {
  communityDoctorSessions,
  communityGroupMemberships,
  communityGroups,
  communityPosts,
  communityReplies,
  communitySessionQuestions,
  users,
} from '../../db/schema/index.js';
import { conflict, notFound, unprocessable } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { page, type Pagination } from '../../lib/pagination.js';
import { assertMayWrite, assertMember, ensureProfile, readableGroup } from './community.access.js';
import { audit, type Actor } from './community.audit.js';
import { COMMUNITY_CONFIG } from './community.config.js';
import { assertKillSwitchOff, getCommunityFlags } from './community.flags.js';
import { notifyMembers } from './community.notify.js';
import { assertPlainText, doctorName, insertTeamReply, outcome } from './community.posts.js';
import { alertIfUrgent, reportFromScreening } from './community.reports.js';
import { screen } from './community.screening.js';

/**
 * Doctor Q&A nights. Members send questions, a moderator approves them, and
 * the answers go in a pinned thread where only the session's doctor and
 * moderators can write.
 */

type Session = typeof communityDoctorSessions.$inferSelect;

const phaseOf = (s: Session, now = new Date()) =>
  s.status !== 'scheduled' ? s.status : now < s.startsAt ? ('upcoming' as const) : now < s.endsAt ? ('live' as const) : ('ended' as const);

const sessionRows = () =>
  db
    .select({
      session: communityDoctorSessions,
      groupName: communityGroups.name,
      firstName: users.firstName,
      lastName: users.lastName,
      postId: communityPosts.id,
    })
    .from(communityDoctorSessions)
    .innerJoin(communityGroups, eq(communityGroups.id, communityDoctorSessions.groupId))
    .innerJoin(users, eq(users.id, communityDoctorSessions.doctorId))
    .leftJoin(communityPosts, eq(communityPosts.sessionId, communityDoctorSessions.id));

type SessionRow = Awaited<ReturnType<typeof sessionRows>>[number];

const serialize = (r: SessionRow) => {
  const phase = phaseOf(r.session);
  return {
    id: r.session.id,
    groupId: r.session.groupId,
    groupName: r.groupName,
    doctorName: doctorName(r),
    title: r.session.title,
    description: r.session.description,
    startsAt: r.session.startsAt,
    endsAt: r.session.endsAt,
    phase,
    questionsOpen: phase === 'upcoming' || phase === 'live',
    postId: r.postId,
  };
};

async function sessionRow(id: string) {
  const [row] = await sessionRows().where(eq(communityDoctorSessions.id, id));
  if (!row) throw notFound('Session');
  return row;
}

/** Which approved questions have a visible answer. */
async function answeredIds(sessionId: string) {
  const rows = await db
    .selectDistinct({ id: communityReplies.questionId })
    .from(communityReplies)
    .innerJoin(communityPosts, eq(communityPosts.id, communityReplies.postId))
    .where(and(eq(communityPosts.sessionId, sessionId), isNotNull(communityReplies.questionId), eq(communityReplies.status, 'visible')));
  return new Set(rows.map((r) => r.id));
}

// ─── Members ─────────────────────────────────────────────────────────────────

/** Coming sessions first, then the last month's, in the groups she has joined. */
export async function listSessions(userId: string, groupId?: string) {
  await ensureProfile(userId);
  if (groupId) await readableGroup(userId, groupId);
  const mine = await db
    .select({ id: communityGroupMemberships.groupId })
    .from(communityGroupMemberships)
    .where(and(eq(communityGroupMemberships.userId, userId), eq(communityGroupMemberships.status, 'active')));
  const groups = groupId ? [groupId] : mine.map((m) => m.id);
  if (!groups.length) return { items: [] };
  const rows = await sessionRows()
    .where(
      and(
        inArray(communityDoctorSessions.groupId, groups),
        eq(communityGroups.status, 'active'),
        gte(communityDoctorSessions.endsAt, new Date(Date.now() - 30 * 86_400_000)),
      ),
    )
    .orderBy(asc(communityDoctorSessions.startsAt))
    .limit(50);
  const items = rows.map(serialize);
  return { items: [...items.filter((s) => s.questionsOpen), ...items.filter((s) => !s.questionsOpen).reverse()] };
}

export async function getSession(userId: string, id: string) {
  await ensureProfile(userId);
  const row = await sessionRow(id);
  const { isMember } = await readableGroup(userId, row.session.groupId);
  const [questions, answered] = await Promise.all([
    db
      .select()
      .from(communitySessionQuestions)
      .where(and(eq(communitySessionQuestions.sessionId, id), or(eq(communitySessionQuestions.status, 'approved'), eq(communitySessionQuestions.userId, userId))))
      .orderBy(asc(communitySessionQuestions.createdAt)),
    answeredIds(id),
  ]);
  return {
    ...serialize(row),
    isMember,
    // Approved questions never say who asked.
    questions: questions.filter((q) => q.status === 'approved').map((q) => ({ id: q.id, body: q.body, isMine: q.userId === userId, isAnswered: answered.has(q.id) })),
    myQuestions: questions
      .filter((q) => q.userId === userId && q.status !== 'withdrawn')
      .map((q) => ({ id: q.id, body: q.body, status: q.status, reviewReason: q.reviewReason, isAnswered: answered.has(q.id) })),
  };
}

export async function askQuestion(userId: string, sessionId: string, body: string) {
  await ensureProfile(userId);
  const { session } = await sessionRow(sessionId);
  await assertMember(userId, session.groupId);
  assertPlainText(body);
  const result = await screen(body);
  const id = newId();
  await db.transaction(async (tx) => {
    await assertMayWrite(tx, userId, 'question');
    await assertMember(userId, session.groupId, tx);
    const [fresh] = await tx.select().from(communityDoctorSessions).where(eq(communityDoctorSessions.id, sessionId)).for('update');
    if (!fresh || !['upcoming', 'live'].includes(phaseOf(fresh))) throw conflict('QUESTIONS_CLOSED', 'This session no longer takes questions');
    await tx.insert(communitySessionQuestions).values({ id, sessionId, userId, body, flags: result.flags, isEmergency: result.isEmergency, createdAt: new Date() });
    // Every question waits for a moderator anyway; only urgent ones also join the main queue.
    if (result.isUrgent) await reportFromScreening(tx, { targetType: 'question', targetId: id, targetUserId: userId, groupId: session.groupId, result });
  });
  await alertIfUrgent(result, session.groupId, id);
  return { question: { id, status: 'pending' as const }, ...(await outcome(userId, { ...result, status: 'held' })) };
}

export async function withdrawQuestion(userId: string, id: string) {
  const result = await db
    .update(communitySessionQuestions)
    .set({ status: 'withdrawn' })
    .where(and(eq(communitySessionQuestions.id, id), eq(communitySessionQuestions.userId, userId), inArray(communitySessionQuestions.status, ['pending', 'approved'])));
  if (!result[0].affectedRows) throw notFound('Question');
}

// ─── Answers ─────────────────────────────────────────────────────────────────

/** Adds an answer to the session thread. Questions with an answer are pinned to the top of it. */
async function answer(
  sessionId: string,
  input: { body: string; questionId?: string },
  by: { doctorId: string } | { actor: Actor; onBehalf: boolean },
) {
  let askerId: string | null = null;
  const result = await db.transaction(async (tx) => {
    await assertKillSwitchOff(tx);
    const [session] = await tx.select().from(communityDoctorSessions).where(eq(communityDoctorSessions.id, sessionId)).for('update');
    // To any other doctor the session does not exist.
    if (!session || ('doctorId' in by && session.doctorId !== by.doctorId)) throw notFound('Session');
    if (session.status !== 'scheduled') throw conflict('SESSION_CLOSED', 'This session is closed');
    const [post] = await tx.select({ id: communityPosts.id }).from(communityPosts).where(and(eq(communityPosts.sessionId, sessionId), eq(communityPosts.status, 'visible')));
    if (!post) throw notFound('Session thread');
    if (input.questionId) {
      const [question] = await tx
        .select()
        .from(communitySessionQuestions)
        .where(and(eq(communitySessionQuestions.id, input.questionId), eq(communitySessionQuestions.sessionId, sessionId)));
      if (!question || question.status !== 'approved') throw conflict('QUESTION_NOT_APPROVED', 'Approve the question before answering it');
      askerId = question.userId;
    }
    const id = await insertTeamReply(tx, {
      postId: post.id,
      body: input.body,
      questionId: input.questionId,
      ...('doctorId' in by
        ? { authorKind: 'doctor' as const, authorUserId: by.doctorId }
        : { authorKind: 'staff' as const, authorAdminId: by.actor.adminId, onBehalfOfDoctorId: by.onBehalf ? session.doctorId : undefined }),
    });
    if ('actor' in by)
      await audit(tx, by.actor, by.onBehalf ? 'session.answer_for_doctor' : 'session.reply', { targetType: 'reply', targetId: id, details: { sessionId, questionId: input.questionId } });
    return { id, postId: post.id };
  });
  if (askerId)
    notifyMembers([askerId], { kind: 'session', title: 'Your question was answered', body: 'There is an answer to your question in the doctor Q&A.', postId: result.postId, sessionId });
  return result;
}

export const answerAsDoctor = (doctorId: string, sessionId: string, input: { body: string; questionId?: string }) => answer(sessionId, input, { doctorId });
export const answerAsStaff = (actor: Actor, sessionId: string, input: { body: string; questionId?: string; onBehalfOfDoctor: boolean }) =>
  answer(sessionId, input, { actor, onBehalf: input.onBehalfOfDoctor });

export async function doctorSessions(doctorId: string) {
  const rows = await sessionRows().where(eq(communityDoctorSessions.doctorId, doctorId)).orderBy(desc(communityDoctorSessions.startsAt)).limit(50);
  return { items: rows.map(serialize) };
}

/** The doctor sees approved questions only, without names. */
export async function doctorSession(doctorId: string, id: string) {
  const row = await sessionRow(id);
  if (row.session.doctorId !== doctorId) throw notFound('Session');
  const questions = await db
    .select()
    .from(communitySessionQuestions)
    .where(and(eq(communitySessionQuestions.sessionId, id), eq(communitySessionQuestions.status, 'approved')))
    .orderBy(asc(communitySessionQuestions.createdAt));
  const answered = await answeredIds(id);
  return { ...serialize(row), questions: questions.map((q) => ({ id: q.id, body: q.body, isAnswered: answered.has(q.id) })) };
}

// ─── Admin ───────────────────────────────────────────────────────────────────

export async function adminSessions(pagination: Pagination) {
  const rows = await sessionRows().orderBy(desc(communityDoctorSessions.startsAt)).limit(pagination.limit).offset(pagination.offset);
  const ids = rows.map((r) => r.session.id);
  const pending = ids.length
    ? await db
        .select({ id: communitySessionQuestions.sessionId, n: count() })
        .from(communitySessionQuestions)
        .where(and(inArray(communitySessionQuestions.sessionId, ids), eq(communitySessionQuestions.status, 'pending')))
        .groupBy(communitySessionQuestions.sessionId)
    : [];
  const counts = new Map(pending.map((p) => [p.id, p.n]));
  return page(
    rows.map((r) => ({ ...serialize(r), doctorId: r.session.doctorId, pendingQuestions: counts.get(r.session.id) ?? 0 })),
    pagination,
  );
}

export async function adminSession(id: string) {
  const row = await sessionRow(id);
  const [questions, answered, replies] = await Promise.all([
    db.select().from(communitySessionQuestions).where(eq(communitySessionQuestions.sessionId, id)).orderBy(asc(communitySessionQuestions.createdAt)),
    answeredIds(id),
    row.postId
      ? db.select().from(communityReplies).where(eq(communityReplies.postId, row.postId)).orderBy(asc(communityReplies.createdAt))
      : [],
  ]);
  return {
    ...serialize(row),
    doctorId: row.session.doctorId,
    questions: questions
      .filter((q) => q.status !== 'withdrawn')
      .map((q) => ({
        id: q.id,
        body: q.body,
        status: q.status,
        flags: q.flags,
        isEmergency: q.isEmergency,
        reviewReason: q.reviewReason,
        isAnswered: answered.has(q.id),
        createdAt: q.createdAt,
      })),
    replies: replies.map((r) => ({
      id: r.id,
      body: r.body,
      status: r.status,
      questionId: r.questionId,
      by: r.authorKind === 'doctor' ? 'doctor' : r.onBehalfOfDoctorId ? 'team_for_doctor' : 'team',
      isPinned: Boolean(r.pinnedAt),
      createdAt: r.createdAt,
    })),
  };
}

const sessionPostBody = (description: string) => description || 'Send your questions before the session. The doctor answers here.';

function assertTimes(startsAt: Date, endsAt: Date) {
  if (endsAt <= startsAt) throw unprocessable('BAD_TIMES', 'The end must be after the start');
  if (endsAt.getTime() - startsAt.getTime() > 12 * 3_600_000) throw unprocessable('BAD_TIMES', 'A session can last up to 12 hours');
}

async function assertActiveDoctor(tx: Tx, doctorId: string) {
  const [doctor] = await tx.select({ role: users.role }).from(users).where(eq(users.id, doctorId));
  if (doctor?.role !== 'doctor') throw unprocessable('NOT_A_DOCTOR', 'Choose a doctor account');
}

export async function createSession(
  actor: Actor,
  input: { groupId: string; doctorId: string; title: string; description: string; startsAt: Date; endsAt: Date },
) {
  assertTimes(input.startsAt, input.endsAt);
  if (input.endsAt <= new Date()) throw unprocessable('BAD_TIMES', 'Choose a time in the future');
  assertPlainText(`${input.title}\n${input.description}`);
  const id = newId();
  await db.transaction(async (tx) => {
    const [group] = await tx.select({ status: communityGroups.status }).from(communityGroups).where(eq(communityGroups.id, input.groupId));
    if (group?.status !== 'active') throw notFound('Group');
    await assertActiveDoctor(tx, input.doctorId);
    const now = new Date();
    await tx.insert(communityDoctorSessions).values({ id, ...input, createdByAdminId: actor.adminId });
    await tx.insert(communityPosts).values({
      id: newId(),
      groupId: input.groupId,
      authorAdminId: actor.adminId,
      kind: 'session',
      title: input.title,
      body: sessionPostBody(input.description),
      status: 'visible',
      flags: [],
      sessionId: id,
      pinnedAt: now,
      lastActivityAt: now,
      createdAt: now,
    });
    await audit(tx, actor, 'session.create', { targetType: 'session', targetId: id, details: { ...input } });
  });
  return adminSession(id);
}

export async function updateSession(
  actor: Actor,
  id: string,
  input: { title?: string; description?: string; startsAt?: Date; endsAt?: Date; status?: 'cancelled' | 'ended'; reason: string },
) {
  const { reason, ...changes } = input;
  assertPlainText(`${input.title ?? ''}\n${input.description ?? ''}`);
  const told = await db.transaction(async (tx) => {
    const [s] = await tx.select().from(communityDoctorSessions).where(eq(communityDoctorSessions.id, id)).for('update');
    if (!s) throw notFound('Session');
    if (s.status !== 'scheduled') throw conflict('SESSION_CLOSED', 'This session is closed');
    const startsAt = input.startsAt ?? s.startsAt;
    const endsAt = input.endsAt ?? s.endsAt;
    assertTimes(startsAt, endsAt);
    const moved = startsAt.getTime() !== s.startsAt.getTime();
    await tx
      .update(communityDoctorSessions)
      .set({ ...changes, ...(moved ? { reminderSentAt: null } : {}), updatedAt: new Date() })
      .where(eq(communityDoctorSessions.id, id));
    await tx
      .update(communityPosts)
      .set({
        title: input.title ?? s.title,
        body: sessionPostBody(input.description ?? s.description),
        // A closed session leaves the top of the group; its thread stays readable.
        ...(input.status ? { pinnedAt: null } : {}),
      })
      .where(eq(communityPosts.sessionId, id));
    await audit(tx, actor, input.status ? `session.${input.status}` : 'session.update', { targetType: 'session', targetId: id, reason, details: changes });
    return input.status === 'cancelled' ? ('cancelled' as const) : moved ? ('moved' as const) : null;
  });
  if (told) {
    const askers = await db
      .select({ userId: communitySessionQuestions.userId })
      .from(communitySessionQuestions)
      .where(and(eq(communitySessionQuestions.sessionId, id), inArray(communitySessionQuestions.status, ['pending', 'approved'])));
    notifyMembers(
      askers.map((a) => a.userId).filter((v): v is string => Boolean(v)),
      {
        kind: 'session',
        title: told === 'cancelled' ? 'Doctor Q&A cancelled' : 'Doctor Q&A moved',
        body: told === 'cancelled' ? 'A doctor Q&A you sent a question to was cancelled.' : 'A doctor Q&A you sent a question to has a new time.',
        sessionId: id,
      },
    );
  }
  return adminSession(id);
}

export async function reviewQuestion(actor: Actor, questionId: string, input: { decision: 'approved' | 'rejected'; reason: string }) {
  const q = await db.transaction(async (tx) => {
    const [row] = await tx.select().from(communitySessionQuestions).where(eq(communitySessionQuestions.id, questionId)).for('update');
    if (!row || row.status === 'withdrawn') throw notFound('Question');
    if (row.status === input.decision) throw conflict('NO_CHANGE', 'This has already been decided');
    await tx
      .update(communitySessionQuestions)
      .set({ status: input.decision, reviewedByAdminId: actor.adminId, reviewReason: input.reason, reviewedAt: new Date() })
      .where(eq(communitySessionQuestions.id, questionId));
    await audit(tx, actor, `question.${input.decision}`, { targetType: 'question', targetId: questionId, reason: input.reason });
    return row;
  });
  if (q.userId)
    notifyMembers([q.userId], {
      kind: 'session',
      title: input.decision === 'approved' ? 'Question approved' : 'Question not approved',
      body: input.decision === 'approved' ? 'Your question for the doctor Q&A was approved.' : `Your question for the doctor Q&A was not approved. Reason: ${input.reason}`,
      pushBody: input.decision === 'approved' ? 'Your question for the doctor Q&A was approved.' : 'A moderator reviewed your question. Open the app to see why.',
      sessionId: q.sessionId,
    });
  return adminSession(q.sessionId);
}

export async function pinReply(actor: Actor, replyId: string, pinned: boolean) {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ status: communityReplies.status, kind: communityPosts.kind })
      .from(communityReplies)
      .innerJoin(communityPosts, eq(communityPosts.id, communityReplies.postId))
      .where(eq(communityReplies.id, replyId));
    if (!row || row.status !== 'visible') throw notFound('Reply');
    if (row.kind !== 'session' && row.kind !== 'staff_thread') throw conflict('NOT_PINNABLE', 'Only answers in staff threads and doctor sessions can be pinned');
    await tx.update(communityReplies).set({ pinnedAt: pinned ? new Date() : null }).where(eq(communityReplies.id, replyId));
    await audit(tx, actor, pinned ? 'reply.pin' : 'reply.unpin', { targetType: 'reply', targetId: replyId });
  });
  return { isPinned: pinned };
}

// ─── Reminders ───────────────────────────────────────────────────────────────

/** Reminds members once, shortly before the session. The claim is one statement, so two servers never both send. */
export async function sendSessionReminders(now = new Date()): Promise<number> {
  const flags = await getCommunityFlags();
  if (!flags.community || !flags.community_doctor_sessions) return 0;
  const until = new Date(now.getTime() + COMMUNITY_CONFIG.sessionReminderMinutes * 60_000);
  const due = await sessionRows()
    .where(
      and(
        eq(communityDoctorSessions.status, 'scheduled'),
        isNull(communityDoctorSessions.reminderSentAt),
        gt(communityDoctorSessions.startsAt, now),
        lte(communityDoctorSessions.startsAt, until),
        eq(communityGroups.status, 'active'),
      ),
    )
    .limit(20);
  let sent = 0;
  for (const row of due) {
    const claimed = await db
      .update(communityDoctorSessions)
      .set({ reminderSentAt: now })
      .where(and(eq(communityDoctorSessions.id, row.session.id), isNull(communityDoctorSessions.reminderSentAt)));
    if (!claimed[0].affectedRows) continue;
    const members = await db
      .select({ userId: communityGroupMemberships.userId })
      .from(communityGroupMemberships)
      .where(and(eq(communityGroupMemberships.groupId, row.session.groupId), eq(communityGroupMemberships.status, 'active'), isNull(communityGroupMemberships.mutedAt)));
    notifyMembers(
      members.map((m) => m.userId),
      { kind: 'session', title: 'Doctor Q&A soon', body: `${doctorName(row)} answers questions in ${row.groupName} soon.`, postId: row.postId, sessionId: row.session.id },
    );
    sent++;
  }
  return sent;
}
