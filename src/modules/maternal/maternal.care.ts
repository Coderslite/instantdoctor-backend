import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { db } from '../../db/client.js';
import {
  admins,
  appointmentPackages,
  appointments,
  doctorProfiles,
  files,
  maternalDoseLogs,
  maternalMessages,
  maternalPregnancies,
  maternalSubscriptions,
  maternalSymptoms,
  prescriptionItems,
  prescriptions,
  users,
} from '../../db/schema/index.js';
import { badRequest, conflict, notFound, unprocessable } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import { realtime } from '../../realtime/gateway.js';
import { assertSlotFree, createAppointment } from '../appointments/appointments.service.js';
import { attachFile, FILE_REF_PREFIX, resolveFileUrls } from '../files/files.service.js';
import { createNotification } from '../notifications/notifications.service.js';
import { callEarning, getPlanSettings, isMember, requireFeature, requireMember, returnCall, serializeSubscription, useCall, activateSubscription, isAfrican } from './maternal.plan.js';
import type * as schemas from './maternal.schemas.js';

/**
 * BumpCare MVP features added in 0043: symptom diary, birth-prep ticks, her
 * standing chat with her doctor, and the calls included in BumpCare Plus.
 * Everything reads and writes maternal_* tables; calls reuse the Instant
 * Doctor appointment flow through createAppointment's member option.
 */

const MATERNAL_PROGRAMME = 'maternal';

async function pregnancyOf(userId: string) {
  const [p] = await db
    .select()
    .from(maternalPregnancies)
    .where(and(eq(maternalPregnancies.userId, userId), inArray(maternalPregnancies.status, ['active', 'postpartum'])))
    .orderBy(desc(maternalPregnancies.createdAt))
    .limit(1);
  if (!p) throw notFound('Pregnancy');
  return p;
}

// ─── Symptom diary ───────────────────────────────────────────────────────────

const serializeSymptom = (s: typeof maternalSymptoms.$inferSelect) => ({
  id: s.id,
  mood: s.mood,
  severity: s.severity,
  symptoms: s.symptoms,
  notes: s.notes,
  loggedAt: s.loggedAt,
});

/** Her latest diary entries, for her doctor's view. */
export async function symptomsOfPregnancy(pregnancyId: string, limit: number) {
  const rows = await db
    .select()
    .from(maternalSymptoms)
    .where(eq(maternalSymptoms.pregnancyId, pregnancyId))
    .orderBy(desc(maternalSymptoms.loggedAt))
    .limit(limit);
  return rows.map(serializeSymptom);
}

export async function listSymptoms(userId: string, limit: number) {
  const p = await pregnancyOf(userId);
  const rows = await db
    .select()
    .from(maternalSymptoms)
    .where(eq(maternalSymptoms.pregnancyId, p.id))
    .orderBy(desc(maternalSymptoms.loggedAt))
    .limit(limit);
  return { items: rows.map(serializeSymptom) };
}

export async function addSymptom(userId: string, input: z.infer<typeof schemas.symptomSchema>) {
  const p = await pregnancyOf(userId);
  const row = {
    id: newId(),
    pregnancyId: p.id,
    userId,
    mood: input.mood,
    severity: input.severity,
    symptoms: input.symptoms,
    notes: input.notes ?? null,
    loggedAt: input.loggedAt ?? new Date(),
  };
  await db.insert(maternalSymptoms).values(row);
  return serializeSymptom({ ...row, createdAt: new Date() });
}

// ─── Medicine dose log ───────────────────────────────────────────────────────

const serializeDose = (d: typeof maternalDoseLogs.$inferSelect) => ({
  id: d.id,
  prescriptionItemId: d.prescriptionItemId,
  medicineName: d.medicineName,
  takenAt: d.takenAt,
});

/** Her latest logged doses, for her doctor's view. */
export async function dosesOfPregnancy(pregnancyId: string, limit: number) {
  const rows = await db
    .select()
    .from(maternalDoseLogs)
    .where(eq(maternalDoseLogs.pregnancyId, pregnancyId))
    .orderBy(desc(maternalDoseLogs.takenAt))
    .limit(limit);
  return rows.map(serializeDose);
}

export async function listDoses(userId: string, query: z.infer<typeof schemas.dosesQuery>) {
  const p = await pregnancyOf(userId);
  const rows = await db
    .select()
    .from(maternalDoseLogs)
    .where(
      and(
        eq(maternalDoseLogs.pregnancyId, p.id),
        query.since ? gt(maternalDoseLogs.takenAt, query.since) : undefined,
      ),
    )
    .orderBy(desc(maternalDoseLogs.takenAt))
    .limit(query.limit);
  return { items: rows.map(serializeDose) };
}

/** Logs a dose of a medicine from one of her own prescriptions. Reads prescriptions; never changes them. */
export async function logDose(userId: string, input: z.infer<typeof schemas.doseLogSchema>) {
  const p = await pregnancyOf(userId);
  const [item] = await db
    .select({ name: prescriptionItems.name, strength: prescriptionItems.strength })
    .from(prescriptionItems)
    .innerJoin(prescriptions, eq(prescriptions.id, prescriptionItems.prescriptionId))
    .where(and(eq(prescriptionItems.id, input.prescriptionItemId), eq(prescriptions.userId, userId)))
    .limit(1);
  if (!item) throw notFound('Medicine');
  const takenAt = input.takenAt ?? new Date();
  if (takenAt.getTime() > Date.now() + 5 * 60_000) throw badRequest('A dose cannot be logged in the future');
  const row = {
    id: newId(),
    pregnancyId: p.id,
    userId,
    prescriptionItemId: input.prescriptionItemId,
    medicineName: [item.name, item.strength].filter(Boolean).join(' ').slice(0, 255),
    takenAt,
  };
  await db.insert(maternalDoseLogs).values(row);
  return serializeDose({ ...row, createdAt: new Date() });
}

/** Undo: removes one of her own logged doses. */
export async function deleteDose(userId: string, id: string) {
  const [res] = await db.delete(maternalDoseLogs).where(and(eq(maternalDoseLogs.id, id), eq(maternalDoseLogs.userId, userId)));
  if (res.affectedRows === 0) throw notFound('Dose');
}

// ─── Birth prep ──────────────────────────────────────────────────────────────

export async function getBirthPrep(userId: string) {
  const p = await pregnancyOf(userId);
  return { done: p.birthPrep ?? {} };
}

/** Merges ticks: { "<section>/<item>": true|false }. */
export async function updateBirthPrep(userId: string, input: z.infer<typeof schemas.birthPrepSchema>) {
  const p = await pregnancyOf(userId);
  const next = { ...(p.birthPrep ?? {}) };
  for (const [k, v] of Object.entries(input.done)) {
    if (v) next[k] = true;
    else delete next[k];
  }
  if (Object.keys(next).length > 500) throw badRequest('Too many checklist items');
  await db.update(maternalPregnancies).set({ birthPrep: next }).where(eq(maternalPregnancies.id, p.id));
  return { done: next };
}

// ─── Chat with her doctor ────────────────────────────────────────────────────

type MessageRow = typeof maternalMessages.$inferSelect;

async function serializeMessages(rows: MessageRow[]) {
  const userIds = [...new Set(rows.map((r) => r.senderUserId).filter((v): v is string => !!v))];
  const adminIds = [...new Set(rows.map((r) => r.senderAdminId).filter((v): v is string => !!v))];
  const fileIds = [...new Set(rows.map((r) => r.fileId).filter((v): v is string => !!v))];
  const [people, staff, fileRows, urls] = await Promise.all([
    userIds.length
      ? db.select({ id: users.id, firstName: users.firstName, lastName: users.lastName, role: users.role }).from(users).where(inArray(users.id, userIds))
      : [],
    adminIds.length ? db.select({ id: admins.id, name: admins.name }).from(admins).where(inArray(admins.id, adminIds)) : [],
    fileIds.length
      ? db.select({ id: files.id, name: files.originalName, contentType: files.contentType, size: files.sizeBytes }).from(files).where(inArray(files.id, fileIds))
      : [],
    resolveFileUrls(fileIds.map((id) => `${FILE_REF_PREFIX}${id}`)),
  ]);
  const person = new Map(people.map((p) => [p.id, p]));
  const admin = new Map(staff.map((a) => [a.id, a]));
  const file = new Map(fileRows.map((f) => [f.id, f]));
  return rows.map((m) => {
    const u = m.senderUserId ? person.get(m.senderUserId) : undefined;
    const name =
      m.senderKind === 'staff'
        ? `${admin.get(m.senderAdminId ?? '')?.name ?? 'BumpCare'} · Care team`
        : m.senderKind === 'doctor'
          ? `Dr ${[u?.firstName, u?.lastName].filter(Boolean).join(' ')}`.trim()
          : [u?.firstName, u?.lastName].filter(Boolean).join(' ');
    const f = m.fileId ? file.get(m.fileId) : undefined;
    return {
      id: m.id,
      senderKind: m.senderKind,
      senderName: name,
      body: m.body,
      attachment: f
        ? { id: f.id, name: f.name, contentType: f.contentType, size: f.size, url: urls.get(`${FILE_REF_PREFIX}${f.id}`) ?? null }
        : null,
      readAt: m.readAt,
      createdAt: m.createdAt,
    };
  });
}

async function threadMessages(pregnancyId: string, query: z.infer<typeof schemas.messagesQuery>) {
  const rows = await db
    .select()
    .from(maternalMessages)
    .where(and(eq(maternalMessages.pregnancyId, pregnancyId), query.before ? lt(maternalMessages.createdAt, query.before) : undefined))
    .orderBy(desc(maternalMessages.createdAt))
    .limit(query.limit);
  return { items: await serializeMessages(rows.reverse()) };
}

/** Her thread. Reading it is free (she keeps her history); sending needs BumpCare Plus. */
export async function listOwnMessages(userId: string, query: z.infer<typeof schemas.messagesQuery>) {
  const p = await pregnancyOf(userId);
  const result = await threadMessages(p.id, query);
  const [unread] = await db
    .select({ n: count() })
    .from(maternalMessages)
    .where(and(eq(maternalMessages.pregnancyId, p.id), ne(maternalMessages.senderKind, 'patient'), isNull(maternalMessages.readAt)));
  return { ...result, unread: unread?.n ?? 0 };
}

export async function sendOwnMessage(userId: string, input: z.infer<typeof schemas.messageSchema>) {
  await requireFeature(userId, 'doctor_chat');
  const p = await pregnancyOf(userId);
  let fileId: string | null = null;
  if (input.fileId) {
    await attachFile({ kind: 'patient', id: userId }, input.fileId, ['chat_attachment']);
    fileId = input.fileId;
  }
  const row = { id: newId(), pregnancyId: p.id, senderKind: 'patient' as const, senderUserId: userId, body: input.body ?? null, fileId };
  await db.insert(maternalMessages).values(row);
  const [saved] = await db.select().from(maternalMessages).where(eq(maternalMessages.id, row.id));
  const [message] = await serializeMessages([saved!]);
  if (p.assignedDoctorId) realtime.toUser(p.assignedDoctorId, 'maternal:message', { pregnancyId: p.id, message });
  return message!;
}

export async function markOwnMessagesRead(userId: string) {
  const p = await pregnancyOf(userId);
  await db
    .update(maternalMessages)
    .set({ readAt: new Date() })
    .where(and(eq(maternalMessages.pregnancyId, p.id), ne(maternalMessages.senderKind, 'patient'), isNull(maternalMessages.readAt)));
}

/** A reply from her doctor (doctor app) or the care team (admin): stored, then she is told. */
async function reply(pregnancyId: string, sender: { kind: 'doctor'; userId: string } | { kind: 'staff'; adminId: string }, body: string) {
  const [p] = await db.select().from(maternalPregnancies).where(eq(maternalPregnancies.id, pregnancyId)).limit(1);
  if (!p) throw notFound('Pregnancy');
  const row = {
    id: newId(),
    pregnancyId,
    senderKind: sender.kind,
    senderUserId: sender.kind === 'doctor' ? sender.userId : null,
    senderAdminId: sender.kind === 'staff' ? sender.adminId : null,
    body,
  };
  await db.insert(maternalMessages).values(row);
  // Everything she has sent so far has now been seen by the care team.
  await db
    .update(maternalMessages)
    .set({ readAt: new Date() })
    .where(and(eq(maternalMessages.pregnancyId, pregnancyId), eq(maternalMessages.senderKind, 'patient'), isNull(maternalMessages.readAt)));
  const [saved] = await db.select().from(maternalMessages).where(eq(maternalMessages.id, row.id));
  const [message] = await serializeMessages([saved!]);
  const notify = await createNotification({ userId: p.userId, type: 'chat', title: 'New message from your doctor', uniqueId: pregnancyId });
  notify();
  realtime.toUser(p.userId, 'maternal:message', { pregnancyId, message });
  return message!;
}

async function requireDoctorOf(doctorId: string, pregnancyId: string) {
  const [p] = await db
    .select({ id: maternalPregnancies.id })
    .from(maternalPregnancies)
    .where(and(eq(maternalPregnancies.id, pregnancyId), eq(maternalPregnancies.assignedDoctorId, doctorId)))
    .limit(1);
  if (!p) throw notFound('Patient');
}

export async function doctorListMessages(doctorId: string, pregnancyId: string, query: z.infer<typeof schemas.messagesQuery>) {
  await requireDoctorOf(doctorId, pregnancyId);
  return threadMessages(pregnancyId, query);
}

export async function doctorReply(doctorId: string, pregnancyId: string, input: z.infer<typeof schemas.replySchema>) {
  await requireDoctorOf(doctorId, pregnancyId);
  return reply(pregnancyId, { kind: 'doctor', userId: doctorId }, input.body);
}

// ─── Admin: conversations ────────────────────────────────────────────────────

/** Threads with at least one message, newest activity first, with what is waiting for a reply. */
export async function adminListConversations(query: z.infer<typeof schemas.conversationsQuery>) {
  const last = sql<Date>`max(${maternalMessages.createdAt})`.mapWith(maternalMessages.createdAt);
  const waiting = sql<number>`sum(case when ${maternalMessages.senderKind} = 'patient' and ${maternalMessages.readAt} is null then 1 else 0 end)`;
  const rows = await db
    .select({
      pregnancyId: maternalMessages.pregnancyId,
      lastMessageAt: last,
      waiting,
      total: count(),
    })
    .from(maternalMessages)
    .groupBy(maternalMessages.pregnancyId)
    .having(query.waiting ? sql`${waiting} > 0` : undefined)
    .orderBy(desc(last))
    .limit(query.limit)
    .offset(query.offset);
  if (!rows.length) return { items: [] };
  const ids = rows.map((r) => r.pregnancyId);
  const doctor = users;
  const meta = await db
    .select({
      id: maternalPregnancies.id,
      dueDate: maternalPregnancies.dueDate,
      isHighRisk: maternalPregnancies.isHighRisk,
      patientId: maternalPregnancies.userId,
      assignedDoctorId: maternalPregnancies.assignedDoctorId,
    })
    .from(maternalPregnancies)
    .where(inArray(maternalPregnancies.id, ids));
  const peopleIds = [...new Set(meta.flatMap((m) => [m.patientId, m.assignedDoctorId]).filter((v): v is string => !!v))];
  const people = await db
    .select({ id: doctor.id, firstName: doctor.firstName, lastName: doctor.lastName, email: doctor.email })
    .from(doctor)
    .where(inArray(doctor.id, peopleIds));
  const personOf = new Map(people.map((p) => [p.id, p]));
  const lastRows = await db
    .select()
    .from(maternalMessages)
    .where(
      and(
        inArray(maternalMessages.pregnancyId, ids),
        sql`${maternalMessages.createdAt} = (select max(m2.created_at) from maternal_messages m2 where m2.pregnancy_id = ${maternalMessages.pregnancyId})`,
      ),
    );
  const lastOf = new Map(lastRows.map((m) => [m.pregnancyId, m]));
  const metaOf = new Map(meta.map((m) => [m.id, m]));
  return {
    items: rows.map((r) => {
      const m = metaOf.get(r.pregnancyId);
      const patient = m ? personOf.get(m.patientId) : undefined;
      const doc = m?.assignedDoctorId ? personOf.get(m.assignedDoctorId) : undefined;
      const lm = lastOf.get(r.pregnancyId);
      return {
        pregnancyId: r.pregnancyId,
        patient: patient ? { id: patient.id, firstName: patient.firstName, lastName: patient.lastName, email: patient.email } : null,
        assignedDoctor: doc ? { id: doc.id, firstName: doc.firstName, lastName: doc.lastName } : null,
        dueDate: m?.dueDate ?? null,
        isHighRisk: m?.isHighRisk ?? false,
        waiting: Number(r.waiting ?? 0),
        total: Number(r.total),
        lastMessageAt: r.lastMessageAt,
        lastMessage: lm ? { senderKind: lm.senderKind, body: lm.body, hasAttachment: lm.fileId !== null } : null,
      };
    }),
  };
}

export async function adminListMessages(pregnancyId: string, query: z.infer<typeof schemas.messagesQuery>) {
  const [p] = await db.select({ id: maternalPregnancies.id }).from(maternalPregnancies).where(eq(maternalPregnancies.id, pregnancyId)).limit(1);
  if (!p) throw notFound('Pregnancy');
  return threadMessages(pregnancyId, query);
}

export async function adminReply(adminId: string, pregnancyId: string, input: z.infer<typeof schemas.replySchema>) {
  return reply(pregnancyId, { kind: 'staff', adminId }, input.body);
}

// ─── Admin: BumpCare Plus members ──────────────────────────────────────────

export async function adminListSubscriptions(query: z.infer<typeof schemas.adminSubscriptionsQuery>) {
  const now = new Date();
  const live = or(gt(maternalSubscriptions.trialEndsAt, now), gt(maternalSubscriptions.currentPeriodEnd, now));
  const where = query.status === 'member' ? and(ne(maternalSubscriptions.status, 'expired'), live) : undefined;
  const rows = await db
    .select({ sub: maternalSubscriptions, patient: { id: users.id, firstName: users.firstName, lastName: users.lastName, email: users.email } })
    .from(maternalSubscriptions)
    .innerJoin(users, eq(users.id, maternalSubscriptions.userId))
    .where(where)
    .orderBy(desc(maternalSubscriptions.updatedAt))
    .limit(query.limit)
    .offset(query.offset);
  const [total] = await db.select({ n: count() }).from(maternalSubscriptions).where(where);
  return {
    items: rows.map(({ sub, patient }) => ({
      id: sub.id,
      patient,
      status: isMember(sub, now) ? sub.status : 'expired',
      isMember: isMember(sub, now),
      trialEndsAt: sub.trialEndsAt,
      currentPeriodEnd: sub.currentPeriodEnd,
      cancelledAt: sub.cancelledAt,
      callsUsed: sub.callsUsedInPeriod,
      granted: sub.grantedByAdminId !== null,
      createdAt: sub.createdAt,
    })),
    total: total?.n ?? 0,
    limit: query.limit,
    offset: query.offset,
  };
}

/** Gives a mother one period of BumpCare Plus without payment (e.g. a partner programme). */
export async function adminGrantSubscription(adminId: string, userId: string) {
  const [u] = await db.select({ id: users.id, role: users.role }).from(users).where(eq(users.id, userId)).limit(1);
  if (!u || u.role !== 'user') throw notFound('Patient');
  await db.transaction((tx) => activateSubscription(tx, userId, { grantedByAdminId: adminId }));
  const [plan, african, row] = await Promise.all([
    getPlanSettings(),
    isAfrican(userId),
    db.select().from(maternalSubscriptions).where(eq(maternalSubscriptions.userId, userId)).then((r) => r[0] ?? null),
  ]);
  logger.info({ adminId, userId }, 'BumpCare Plus granted by admin');
  return serializeSubscription(row, plan, african);
}

// ─── Calls included in BumpCare Plus ───────────────────────────────────────

/** The call type members book: the first active BumpCare package (admin-managed). */
async function callPackage() {
  const [pkg] = await db
    .select()
    .from(appointmentPackages)
    .where(and(eq(appointmentPackages.programme, MATERNAL_PROGRAMME), eq(appointmentPackages.isActive, true)))
    .orderBy(asc(appointmentPackages.sortOrder), asc(appointmentPackages.createdAt))
    .limit(1);
  if (!pkg) throw unprocessable('NO_CALL_TYPE', 'Calls are not set up yet. Please message your doctor instead.');
  return pkg;
}

/** Local wall-clock time in a zone → UTC instant (DST-safe enough for whole hours). */
function zonedTime(day: string, hour: number, minute: number, timeZone: string) {
  const guess = new Date(`${day}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00Z`);
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(guess)
    .reduce<Record<string, string>>((acc, p) => ({ ...acc, [p.type]: p.value }), {});
  const asZone = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!);
  return new Date(guess.getTime() - (asZone - guess.getTime()));
}

const BLOCKING = ['pending', 'active'] as const;

/**
 * Bookable times with her doctor on one day, in the plan's call hours.
 * `doctorAvailable` is false when an admin has closed her doctor for booking
 * (booking would be refused with DOCTOR_UNAVAILABLE); no times are offered.
 */
export async function listSlots(userId: string, day: string) {
  const p = await pregnancyOf(userId);
  if (!p.assignedDoctorId) return { timeZone: null, slots: [] };
  const [plan, pkg, [doctor]] = await Promise.all([
    getPlanSettings(),
    callPackage(),
    db.select({ available: doctorProfiles.isAvailable }).from(doctorProfiles).where(eq(doctorProfiles.userId, p.assignedDoctorId)).limit(1),
  ]);
  const h = plan.callHours;
  if (!doctor?.available) {
    return { timeZone: h.timeZone, durationMinutes: Math.round(pkg.durationSeconds / 60), doctorAvailable: false, slots: [] };
  }
  const weekday = ((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7) + 1; // ISO 1..7
  if (!h.days.includes(weekday)) return { timeZone: h.timeZone, durationMinutes: Math.round(pkg.durationSeconds / 60), doctorAvailable: true, slots: [] };
  const from = zonedTime(day, h.startHour, 0, h.timeZone);
  const to = zonedTime(day, h.endHour, 0, h.timeZone);
  const busy = await db
    .select({ start: appointments.startTime, end: appointments.endTime })
    .from(appointments)
    .where(
      and(
        eq(appointments.doctorId, p.assignedDoctorId),
        inArray(appointments.status, [...BLOCKING]),
        lt(appointments.startTime, to),
        gt(appointments.endTime, from),
        or(eq(appointments.isPaid, true), eq(appointments.isTrial, true), gt(appointments.holdExpiresAt, new Date())),
      ),
    );
  const lead = Date.now() + 60 * 60_000; // at least an hour's notice
  const step = h.slotMinutes * 60_000;
  const length = pkg.durationSeconds * 1000;
  const slots: { start: Date; available: boolean }[] = [];
  for (let t = from.getTime(); t + Math.min(length, step) <= to.getTime(); t += step) {
    const end = t + length;
    const clash = busy.some((b) => b.start.getTime() < end && b.end.getTime() > t);
    slots.push({ start: new Date(t), available: !clash && t >= lead });
  }
  return { timeZone: h.timeZone, durationMinutes: Math.round(length / 60_000), doctorAvailable: true, slots };
}

async function serializeCalls(rows: (typeof appointments.$inferSelect)[]) {
  const docIds = [...new Set(rows.map((r) => r.doctorId).filter((v): v is string => !!v))];
  const ids = rows.map((r) => r.id);
  const [docs, rx] = await Promise.all([
    docIds.length ? db.select({ id: users.id, firstName: users.firstName, lastName: users.lastName }).from(users).where(inArray(users.id, docIds)) : [],
    ids.length
      ? db
          .select({ appointmentId: prescriptions.appointmentId, notes: prescriptions.notes, text: prescriptions.prescription })
          .from(prescriptions)
          .where(inArray(prescriptions.appointmentId, ids))
      : [],
  ]);
  const doc = new Map(docs.map((d) => [d.id, d]));
  return rows.map((a) => {
    const d = a.doctorId ? doc.get(a.doctorId) : undefined;
    const notes = rx.filter((r) => r.appointmentId === a.id).map((r) => r.notes ?? r.text).filter(Boolean);
    return {
      id: a.id,
      status: a.status,
      startTime: a.startTime,
      endTime: a.endTime,
      title: a.packageLabel,
      features: a.packageFeatures,
      complaint: a.complaint,
      doctor: d ? { id: d.id, firstName: d.firstName, lastName: d.lastName } : null,
      doctorNotes: notes.length ? notes.join('\n\n') : null,
      canChange: a.status === 'pending' && a.startTime.getTime() > Date.now() + 60 * 60_000,
    };
  });
}

/** Her BumpCare calls with one doctor, newest first, for that doctor's view. */
export async function callsWithDoctor(userId: string, doctorId: string) {
  const rows = await db
    .select()
    .from(appointments)
    .where(
      and(
        eq(appointments.userId, userId),
        eq(appointments.doctorId, doctorId),
        isNotNull(appointments.maternalSubscriptionId),
        ne(appointments.status, 'deleted'),
      ),
    )
    .orderBy(desc(appointments.startTime))
    .limit(50);
  return serializeCalls(rows);
}

export async function listCalls(userId: string) {
  const rows = await db
    .select()
    .from(appointments)
    .where(and(eq(appointments.userId, userId), isNotNull(appointments.maternalSubscriptionId), ne(appointments.status, 'deleted')))
    .orderBy(desc(appointments.startTime))
    .limit(100);
  return { items: await serializeCalls(rows) };
}

/** Books a call with HER doctor, included in her plan. */
export async function bookCall(
  userId: string,
  input: z.infer<typeof schemas.memberBookingSchema>,
  idempotencyKey: string | undefined,
  timeZone: string | null | undefined,
) {
  const p = await pregnancyOf(userId);
  if (!p.assignedDoctorId) throw unprocessable('NO_DOCTOR', 'We are still matching you with a doctor');
  await requireMember(userId);
  const [plan, pkg] = await Promise.all([getPlanSettings(), callPackage()]);
  const { appointment, created } = await createAppointment(
    userId,
    {
      packageId: pkg.id,
      doctorId: p.assignedDoctorId,
      startTime: input.startTime,
      complaint: input.complaint,
      symptoms: input.symptoms,
      isTrial: false,
      useFamilyCredit: false,
    } as Parameters<typeof createAppointment>[1],
    idempotencyKey,
    timeZone,
    { earning: (african) => callEarning(plan, african), useCall: (tx) => useCall(tx, userId) },
  );
  const [row] = await db.select().from(appointments).where(eq(appointments.id, appointment.id));
  const [call] = await serializeCalls([row!]);
  return { call: call!, created };
}

async function ownCall(userId: string, id: string) {
  const [row] = await db
    .select()
    .from(appointments)
    .where(and(eq(appointments.id, id), eq(appointments.userId, userId), isNotNull(appointments.maternalSubscriptionId)))
    .limit(1);
  if (!row) throw notFound('Call');
  if (row.status !== 'pending' || row.startTime.getTime() <= Date.now() + 60 * 60_000) {
    throw conflict('TOO_LATE_TO_CHANGE', 'This call can no longer be changed. Message your doctor instead.');
  }
  return row;
}

/** She cancels in time: the call is given back to her plan. */
export async function cancelCall(userId: string, id: string) {
  const row = await ownCall(userId, id);
  await db.transaction(async (tx) => {
    await tx.update(appointments).set({ status: 'cancelled' }).where(and(eq(appointments.id, id), eq(appointments.status, 'pending')));
    await returnCall(tx, row.maternalSubscriptionId!);
  });
  realtime.toUser(userId, 'appointment:updated', { id, status: 'cancelled', isPaid: row.isPaid });
  if (row.doctorId) realtime.toUser(row.doctorId, 'appointment:updated', { id, status: 'cancelled', isPaid: row.isPaid });
  const [fresh] = await db.select().from(appointments).where(eq(appointments.id, id));
  return (await serializeCalls([fresh!]))[0]!;
}

export async function rescheduleCall(userId: string, id: string, input: z.infer<typeof schemas.rescheduleSchema>) {
  const row = await ownCall(userId, id);
  if (input.startTime.getTime() < Date.now() + 60 * 60_000) throw badRequest('Choose a time at least an hour from now');
  const length = row.endTime.getTime() - row.startTime.getTime();
  const endTime = new Date(input.startTime.getTime() + length);
  await db.transaction(async (tx) => {
    if (row.doctorId) {
      // Same serialisation as bookings: lock the doctor, then check the slot.
      await tx.select({ id: users.id }).from(users).where(eq(users.id, row.doctorId)).for('update');
      await assertSlotFree(tx, row.doctorId, input.startTime, endTime, id);
    }
    await tx.update(appointments).set({ startTime: input.startTime, endTime }).where(eq(appointments.id, id));
  });
  if (row.doctorId) realtime.toUser(row.doctorId, 'appointment:updated', { id, status: row.status, isPaid: row.isPaid });
  const [fresh] = await db.select().from(appointments).where(eq(appointments.id, id));
  return (await serializeCalls([fresh!]))[0]!;
}

