import { and, asc, count, desc, eq, gte, inArray, isNull, like, lte, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/mysql-core';
import type { z } from 'zod';
import { db, type Executor } from '../../db/client.js';
import {
  appointmentPackages,
  appointments,
  doctorProfiles,
  maternalAlerts,
  maternalContent,
  maternalMessages,
  maternalPregnancies,
  maternalVisits,
  maternalVitals,
  maternalWaitlist,
  users,
} from '../../db/schema/index.js';
import { sendPush } from '../../integrations/push.js';
import { isDuplicateKeyError } from '../../lib/db-errors.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { logger } from '../../lib/logger.js';
import { listPackagesForUser } from '../appointments/appointments.service.js';
import {
  ALERT_MESSAGES,
  ANTENATAL_SCHEDULE_WEEKS,
  CLINICAL_SIGN_OFF,
  MATERNAL_THRESHOLDS,
  POSTPARTUM_CHECKS,
  PREGNANCY_LENGTH_DAYS,
  type AlertKind,
} from './maternal.clinical-config.js';
import { pickDoctorForNewMother } from './maternal.assignment.js';
import { callsWithDoctor, dosesOfPregnancy, symptomsOfPregnancy } from './maternal.care.js';
import { getMaternalFlags } from './maternal.flags.js';
import type * as schemas from './maternal.schemas.js';

export const MATERNAL_PROGRAMME = 'maternal';

type Pregnancy = typeof maternalPregnancies.$inferSelect;
type Vital = typeof maternalVitals.$inferSelect;
type Alert = typeof maternalAlerts.$inferSelect;
type Doctor = { id: string; firstName: string | null; lastName: string | null; specialization: string | null };

const noPregnancy = () => new AppError(404, 'NO_PREGNANCY', 'No pregnancy profile yet');

// ─── Dates (calendar dates as YYYY-MM-DD, UTC) ───────────────────────────────

const DAY = 86_400_000;
const toDate = (iso: string) => new Date(`${iso}T00:00:00Z`);
const toIso = (d: Date) => d.toISOString().slice(0, 10);
const today = () => toIso(new Date());
const addDays = (iso: string, days: number) => toIso(new Date(toDate(iso).getTime() + days * DAY));
const daysBetween = (from: string, to: string) => Math.round((toDate(to).getTime() - toDate(from).getTime()) / DAY);

/** First day of the last period, from whichever date the patient gave. */
export const lmpOf = (p: Pick<Pregnancy, 'lmpDate' | 'dueDate'>) => p.lmpDate ?? addDays(p.dueDate!, -PREGNANCY_LENGTH_DAYS);
const dueOf = (p: Pick<Pregnancy, 'lmpDate' | 'dueDate'>) => p.dueDate ?? addDays(p.lmpDate!, PREGNANCY_LENGTH_DAYS);

export function gestationOn(p: Pick<Pregnancy, 'lmpDate' | 'dueDate'>, on: string) {
  const days = Math.max(0, daysBetween(lmpOf(p), on));
  return { weeks: Math.floor(days / 7), days: days % 7 };
}

// ─── Serializers ─────────────────────────────────────────────────────────────

async function doctorsById(ids: Array<string | null>, executor: Executor = db): Promise<Map<string, Doctor>> {
  const wanted = [...new Set(ids.filter((v): v is string => Boolean(v)))];
  if (wanted.length === 0) return new Map();
  const rows = await executor
    .select({ id: users.id, firstName: users.firstName, lastName: users.lastName, specialization: doctorProfiles.specialization })
    .from(users)
    .leftJoin(doctorProfiles, eq(doctorProfiles.userId, users.id))
    .where(inArray(users.id, wanted));
  return new Map(rows.map((r) => [r.id, r]));
}

function serializePregnancy(p: Pregnancy, doctors: Map<string, Doctor>) {
  return {
    id: p.id,
    status: p.status,
    lmpDate: lmpOf(p),
    dueDate: dueOf(p),
    datedBy: p.lmpDate ? ('lmp' as const) : ('due_date' as const),
    gestation: p.status === 'active' ? gestationOn(p, today()) : null,
    parity: p.parity,
    bloodGroup: p.bloodGroup,
    isHighRisk: p.isHighRisk,
    highRiskNote: p.highRiskNote,
    highRiskSetAt: p.highRiskSetAt,
    assignedDoctor: p.assignedDoctorId ? (doctors.get(p.assignedDoctorId) ?? null) : null,
    deliveryDate: p.deliveryDate,
    deliveryNotes: p.deliveryNotes,
    babyNickname: p.babyNickname,
    birthFacility: p.birthFacility,
    emergencyContacts: p.emergencyContacts ?? [],
    conditions: p.conditions ?? [],
    pregnancyHistory: p.pregnancyHistory,
    preferences: p.preferences ?? {},
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

const serializeVisit = (v: typeof maternalVisits.$inferSelect) => ({
  id: v.id,
  phase: v.phase,
  kind: v.kind,
  label: v.label,
  weekOfPregnancy: v.weekOfPregnancy,
  dueDate: v.dueDate,
  status: v.status,
  completedAt: v.completedAt,
  notes: v.notes,
  appointmentId: v.appointmentId,
});

const serializeVital = (v: Vital) => ({
  id: v.id,
  systolic: v.systolic,
  diastolic: v.diastolic,
  weightKg: v.weightKg,
  glucoseMmol: v.glucoseMmol,
  fetalMovements: v.fetalMovements,
  fetalMovementMinutes: v.fetalMovementMinutes,
  measuredAt: v.measuredAt,
  note: v.note,
  createdAt: v.createdAt,
});

/** What the patient sees: status and the neutral message, never internal notes. */
const serializePatientAlert = (a: Alert, doctors: Map<string, Doctor>) => ({
  id: a.id,
  kind: a.kind,
  severity: a.severity,
  status: a.status,
  message: a.message,
  vitalId: a.vitalId,
  assignedDoctor: a.assignedDoctorId ? (doctors.get(a.assignedDoctorId) ?? null) : null,
  createdAt: a.createdAt,
  acknowledgedAt: a.acknowledgedAt,
  escalatedAt: a.escalatedAt,
  resolvedAt: a.resolvedAt,
});

// ─── Pregnancy profile ───────────────────────────────────────────────────────

async function currentPregnancy(userId: string, executor: Executor = db, lock = false) {
  const query = executor
    .select()
    .from(maternalPregnancies)
    .where(and(eq(maternalPregnancies.userId, userId), inArray(maternalPregnancies.status, ['active', 'postpartum'])))
    .orderBy(desc(maternalPregnancies.createdAt))
    .limit(1);
  const [row] = lock ? await query.for('update') : await query;
  return row ?? null;
}

async function requireCurrentPregnancy(userId: string, executor: Executor = db) {
  const row = await currentPregnancy(userId, executor);
  if (!row) throw noPregnancy();
  return row;
}

export async function getPregnancy(userId: string) {
  const p = await currentPregnancy(userId);
  if (!p) return { pregnancy: null };
  return { pregnancy: serializePregnancy(p, await doctorsById([p.assignedDoctorId])) };
}

function assertPlausibleDates(dates: { lmpDate?: string | null; dueDate?: string | null }) {
  const lmp = dates.lmpDate ?? addDays(dates.dueDate!, -PREGNANCY_LENGTH_DAYS);
  const sinceLmp = daysBetween(lmp, today());
  // From conception-ish to a little past term: wider than any clinical rule on purpose; it only catches typos.
  if (sinceLmp < 0 || sinceLmp > PREGNANCY_LENGTH_DAYS + 21) {
    throw new AppError(422, 'INVALID_PREGNANCY_DATES', 'These dates do not describe a current pregnancy');
  }
}

/** Antenatal visits still ahead, from the clinical config. Visits already recorded are kept. */
async function scheduleAntenatal(executor: Executor, pregnancy: Pregnancy, keepKinds: Set<string>) {
  const lmp = lmpOf(pregnancy);
  const now = today();
  const rows = ANTENATAL_SCHEDULE_WEEKS.map((week) => ({
    id: newId(),
    pregnancyId: pregnancy.id,
    phase: 'antenatal' as const,
    kind: `anc_w${week}`,
    label: `Antenatal visit · week ${week}`,
    weekOfPregnancy: week,
    dueDate: addDays(lmp, week * 7),
  })).filter((v) => v.dueDate >= now && !keepKinds.has(v.kind));
  if (rows.length) await executor.insert(maternalVisits).values(rows);
}

/** The 0043 "about her" fields she sent (undefined = leave as is). */
function aboutHer(input: z.infer<typeof schemas.pregnancySchema>) {
  const patch: Partial<typeof maternalPregnancies.$inferInsert> = {};
  if (input.babyNickname !== undefined) patch.babyNickname = input.babyNickname || null;
  if (input.birthFacility !== undefined) patch.birthFacility = input.birthFacility || null;
  if (input.emergencyContacts !== undefined) patch.emergencyContacts = input.emergencyContacts;
  if (input.conditions !== undefined) patch.conditions = input.conditions;
  if (input.pregnancyHistory !== undefined) patch.pregnancyHistory = input.pregnancyHistory || null;
  if (input.preferences !== undefined) patch.preferences = input.preferences;
  return patch;
}

export async function upsertPregnancy(userId: string, input: z.infer<typeof schemas.pregnancySchema>) {
  const created = await db.transaction(async (tx) => {
    // Serialise per user so two taps can't create two pregnancies.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
    const existing = await currentPregnancy(userId, tx, true);
    const redating = input.lmpDate !== undefined || input.dueDate !== undefined;

    if (!existing) {
      if (!redating) throw badRequest('Give lmpDate or dueDate', [{ path: 'lmpDate', message: 'required' }]);
      assertPlausibleDates(input);
      const row: typeof maternalPregnancies.$inferInsert = {
        id: newId(),
        userId,
        lmpDate: input.lmpDate ?? null,
        dueDate: input.lmpDate ? null : input.dueDate!,
        parity: input.parity ?? null,
        bloodGroup: input.bloodGroup ?? null,
        ...aboutHer(input),
        // Every new mother gets a doctor straight away, in rotation.
        assignedDoctorId: await pickDoctorForNewMother(tx),
      };
      await tx.insert(maternalPregnancies).values(row);
      const [p] = await tx.select().from(maternalPregnancies).where(eq(maternalPregnancies.id, row.id!));
      await scheduleAntenatal(tx, p!, new Set());
      return true;
    }

    if (redating && existing.status !== 'active') {
      throw conflict('PREGNANCY_DELIVERED', 'Dates cannot change after delivery has been recorded');
    }
    const patch: Partial<typeof maternalPregnancies.$inferInsert> = {};
    if (input.parity !== undefined) patch.parity = input.parity;
    if (input.bloodGroup !== undefined) patch.bloodGroup = input.bloodGroup;
    Object.assign(patch, aboutHer(input));
    if (redating) {
      assertPlausibleDates(input);
      patch.lmpDate = input.lmpDate ?? null;
      patch.dueDate = input.lmpDate ? null : input.dueDate!;
    }
    if (Object.keys(patch).length) {
      await tx.update(maternalPregnancies).set(patch).where(eq(maternalPregnancies.id, existing.id));
    }
    if (redating) {
      // Re-plan visits not yet attended; keep the ones the patient already recorded.
      await tx
        .delete(maternalVisits)
        .where(and(eq(maternalVisits.pregnancyId, existing.id), eq(maternalVisits.phase, 'antenatal'), eq(maternalVisits.status, 'upcoming')));
      const kept = await tx
        .select({ kind: maternalVisits.kind })
        .from(maternalVisits)
        .where(and(eq(maternalVisits.pregnancyId, existing.id), eq(maternalVisits.phase, 'antenatal')));
      const [p] = await tx.select().from(maternalPregnancies).where(eq(maternalPregnancies.id, existing.id));
      await scheduleAntenatal(tx, p!, new Set(kept.map((k) => k.kind)));
    }
    return false;
  });
  return { created, ...(await getPregnancy(userId)) };
}

export async function recordDelivery(userId: string, input: z.infer<typeof schemas.deliverySchema>) {
  const now = today();
  if (input.deliveryDate > now || daysBetween(input.deliveryDate, now) > 90) {
    throw badRequest('deliveryDate must be within the last 90 days', [{ path: 'deliveryDate', message: 'out of range' }]);
  }
  await db.transaction(async (tx) => {
    const p = await currentPregnancy(userId, tx, true);
    if (!p) throw noPregnancy();
    if (p.status !== 'active') throw conflict('PREGNANCY_DELIVERED', 'Delivery has already been recorded');
    await tx
      .update(maternalPregnancies)
      .set({ status: 'postpartum', deliveryDate: input.deliveryDate, deliveryNotes: input.notes ?? null })
      .where(eq(maternalPregnancies.id, p.id));
    await tx
      .update(maternalVisits)
      .set({ status: 'cancelled' })
      .where(and(eq(maternalVisits.pregnancyId, p.id), eq(maternalVisits.phase, 'antenatal'), eq(maternalVisits.status, 'upcoming')));
    await tx.insert(maternalVisits).values(
      POSTPARTUM_CHECKS.map((c) => ({
        id: newId(),
        pregnancyId: p.id,
        phase: 'postpartum' as const,
        kind: c.kind,
        label: c.label,
        weekOfPregnancy: null,
        dueDate: addDays(input.deliveryDate, c.days),
      })),
    );
  });
  return getPregnancy(userId);
}

// ─── Visits ──────────────────────────────────────────────────────────────────

export async function listVisits(userId: string) {
  const p = await requireCurrentPregnancy(userId);
  const rows = await db.select().from(maternalVisits).where(eq(maternalVisits.pregnancyId, p.id)).orderBy(asc(maternalVisits.dueDate));
  return { items: rows.map(serializeVisit) };
}

export async function updateVisit(userId: string, visitId: string, input: z.infer<typeof schemas.updateVisitSchema>) {
  const [row] = await db
    .select({ visit: maternalVisits })
    .from(maternalVisits)
    .innerJoin(maternalPregnancies, eq(maternalPregnancies.id, maternalVisits.pregnancyId))
    .where(and(eq(maternalVisits.id, visitId), eq(maternalPregnancies.userId, userId)))
    .limit(1);
  if (!row) throw notFound('Visit');
  if (row.visit.status === 'cancelled') throw conflict('VISIT_CANCELLED', 'This visit was cancelled');
  await db
    .update(maternalVisits)
    .set({
      status: input.status,
      completedAt: input.status === 'completed' ? new Date() : null,
      ...(input.notes !== undefined ? { notes: input.notes } : {}),
    })
    .where(eq(maternalVisits.id, visitId));
  const [updated] = await db.select().from(maternalVisits).where(eq(maternalVisits.id, visitId));
  return serializeVisit(updated!);
}

// ─── Vitals and alerts ───────────────────────────────────────────────────────

type NewAlert = { kind: AlertKind; severity: 'urgent' | 'attention'; details: Record<string, unknown> };

/** Compares a reading with the configured thresholds. Returns review requests, never a diagnosis. */
async function evaluateVital(executor: Executor, p: Pregnancy, v: Vital): Promise<NewAlert[]> {
  const t = MATERNAL_THRESHOLDS;
  const out: NewAlert[] = [];

  if (v.systolic !== null && v.diastolic !== null) {
    const urgent = v.systolic >= t.bloodPressure.urgent.systolic || v.diastolic >= t.bloodPressure.urgent.diastolic;
    const attention = v.systolic >= t.bloodPressure.attention.systolic || v.diastolic >= t.bloodPressure.attention.diastolic;
    if (urgent || attention) {
      out.push({
        kind: 'blood_pressure',
        severity: urgent ? 'urgent' : 'attention',
        details: { reading: { systolic: v.systolic, diastolic: v.diastolic }, threshold: urgent ? t.bloodPressure.urgent : t.bloodPressure.attention },
      });
    }
  }

  if (v.glucoseMmol !== null && v.glucoseMmol > t.glucose.attentionMmol) {
    out.push({ kind: 'glucose', severity: 'attention', details: { reading: { glucoseMmol: v.glucoseMmol }, threshold: t.glucose } });
  }

  if (v.weightKg !== null) {
    const { min, max } = t.weightGain.compareWithinDays;
    const [previous] = await executor
      .select({ weightKg: maternalVitals.weightKg, measuredAt: maternalVitals.measuredAt })
      .from(maternalVitals)
      .where(
        and(
          eq(maternalVitals.pregnancyId, p.id),
          sql`${maternalVitals.weightKg} is not null`,
          gte(maternalVitals.measuredAt, new Date(v.measuredAt.getTime() - max * DAY)),
          lte(maternalVitals.measuredAt, new Date(v.measuredAt.getTime() - min * DAY)),
        ),
      )
      .orderBy(desc(maternalVitals.measuredAt))
      .limit(1);
    if (previous?.weightKg != null) {
      const days = (v.measuredAt.getTime() - previous.measuredAt.getTime()) / DAY;
      const perWeek = Math.round(((v.weightKg - previous.weightKg) / (days / 7)) * 100) / 100;
      if (perWeek >= t.weightGain.attentionKgPerWeek) {
        out.push({
          kind: 'weight_gain',
          severity: 'attention',
          details: { reading: { weightKg: v.weightKg, previousKg: previous.weightKg, days: Math.round(days * 10) / 10, kgPerWeek: perWeek }, threshold: t.weightGain },
        });
      }
    }
  }

  if (v.fetalMovements !== null && v.fetalMovementMinutes !== null && p.status === 'active') {
    const week = gestationOn(p, toIso(v.measuredAt)).weeks;
    const fm = t.fetalMovement;
    if (week >= fm.fromWeek && v.fetalMovementMinutes >= fm.windowMinutes && v.fetalMovements < fm.minimumCount) {
      out.push({
        kind: 'fetal_movement',
        severity: 'urgent',
        details: { reading: { count: v.fetalMovements, minutes: v.fetalMovementMinutes, week }, threshold: fm },
      });
    }
  }
  return out;
}

async function insertAlerts(executor: Executor, p: Pregnancy, source: 'vital' | 'red_flag', alerts: NewAlert[], vitalId: string | null) {
  const rows = alerts.map((a) => ({
    id: newId(),
    pregnancyId: p.id,
    userId: p.userId,
    vitalId,
    source,
    kind: a.kind,
    severity: a.severity,
    message: ALERT_MESSAGES[a.kind],
    details: { ...a.details, signOff: CLINICAL_SIGN_OFF.status },
    assignedDoctorId: p.assignedDoctorId,
  }));
  if (rows.length) await executor.insert(maternalAlerts).values(rows);
  return rows.map((r) => r.id);
}

/** Best effort and off by default (flag `notifyDoctors`): failures are logged, never thrown. */
async function notifyDoctor(alertIds: string[]) {
  try {
    if (!alertIds.length || !(await getMaternalFlags()).notifyDoctors) return;
    const rows = await db
      .select({ id: maternalAlerts.id, message: maternalAlerts.message, severity: maternalAlerts.severity, token: users.fcmToken })
      .from(maternalAlerts)
      .innerJoin(users, eq(users.id, maternalAlerts.assignedDoctorId))
      .where(and(inArray(maternalAlerts.id, alertIds), eq(users.role, 'doctor')));
    for (const r of rows) {
      await sendPush([r.token], {
        title: r.severity === 'urgent' ? 'Urgent: BumpCare patient needs review' : 'BumpCare patient needs review',
        body: r.message,
        data: { type: 'maternal_alert', alertId: r.id },
      });
    }
  } catch (err) {
    logger.warn({ err }, 'Maternal alert doctor notification failed');
  }
}

export async function addVital(userId: string, input: z.infer<typeof schemas.vitalSchema>) {
  const measuredAt = input.measuredAt ?? new Date();
  if (measuredAt.getTime() > Date.now() + 5 * 60_000) {
    throw badRequest('measuredAt cannot be in the future', [{ path: 'measuredAt', message: 'in the future' }]);
  }
  const { vital, alertIds } = await db.transaction(async (tx) => {
    const p = await currentPregnancy(userId, tx);
    if (!p) throw noPregnancy();
    const id = newId();
    await tx.insert(maternalVitals).values({
      id,
      pregnancyId: p.id,
      userId,
      systolic: input.systolic ?? null,
      diastolic: input.diastolic ?? null,
      weightKg: input.weightKg ?? null,
      glucoseMmol: input.glucoseMmol ?? null,
      fetalMovements: input.fetalMovements ?? null,
      fetalMovementMinutes: input.fetalMovementMinutes ?? null,
      measuredAt,
      note: input.note ?? null,
    });
    const [vital] = await tx.select().from(maternalVitals).where(eq(maternalVitals.id, id));
    const alertIds = await insertAlerts(tx, p, 'vital', await evaluateVital(tx, p, vital!), id);
    return { vital: vital!, alertIds };
  });
  void notifyDoctor(alertIds);
  const alerts = alertIds.length ? await db.select().from(maternalAlerts).where(inArray(maternalAlerts.id, alertIds)) : [];
  const doctors = await doctorsById(alerts.map((a) => a.assignedDoctorId));
  return { vital: serializeVital(vital), alerts: alerts.map((a) => serializePatientAlert(a, doctors)) };
}

export async function listVitals(userId: string, limit: number) {
  const p = await requireCurrentPregnancy(userId);
  const rows = await db
    .select()
    .from(maternalVitals)
    .where(eq(maternalVitals.pregnancyId, p.id))
    .orderBy(desc(maternalVitals.measuredAt))
    .limit(limit);
  return { items: rows.map(serializeVital) };
}

export async function reportRedFlags(userId: string, input: z.infer<typeof schemas.redFlagSchema>) {
  const { alertIds } = await db.transaction(async (tx) => {
    const p = await currentPregnancy(userId, tx);
    if (!p) throw noPregnancy();
    const alertIds = await insertAlerts(
      tx,
      p,
      'red_flag',
      [{ kind: 'red_flag', severity: 'urgent', details: { symptoms: input.symptoms, note: input.note ?? null } }],
      null,
    );
    return { alertIds };
  });
  void notifyDoctor(alertIds);
  const [alert] = await db.select().from(maternalAlerts).where(eq(maternalAlerts.id, alertIds[0]!));
  return serializePatientAlert(alert!, await doctorsById([alert!.assignedDoctorId]));
}

export async function listOwnAlerts(userId: string) {
  const rows = await db
    .select()
    .from(maternalAlerts)
    .where(eq(maternalAlerts.userId, userId))
    .orderBy(desc(maternalAlerts.createdAt))
    .limit(50);
  const doctors = await doctorsById(rows.map((r) => r.assignedDoctorId));
  return { items: rows.map((r) => serializePatientAlert(r, doctors)) };
}

// ─── Booking (reuses the Instant Doctor booking pipeline unchanged) ──────────

export function listMaternalPackages(userId: string) {
  return listPackagesForUser(userId, MATERNAL_PROGRAMME);
}

// ─── Doctor ──────────────────────────────────────────────────────────────────

const openStatuses = ['open', 'escalated'] as const;

export async function listDoctorPatients(doctorId: string) {
  const rows = await db
    .select({
      pregnancy: maternalPregnancies,
      patient: { id: users.id, firstName: users.firstName, lastName: users.lastName },
      openAlerts: sql<number>`(select count(*) from maternal_alerts a where a.pregnancy_id = ${maternalPregnancies.id} and a.status in ('open','escalated'))`,
      urgentOpenAlerts: sql<number>`(select count(*) from maternal_alerts a where a.pregnancy_id = ${maternalPregnancies.id} and a.status in ('open','escalated') and a.severity = 'urgent')`,
      waiting: sql<number>`(select count(*) from maternal_messages m where m.pregnancy_id = ${maternalPregnancies.id} and m.sender_kind = 'patient' and m.read_at is null)`,
      lastMessageAt: sql<Date | null>`(select max(m.created_at) from maternal_messages m where m.pregnancy_id = ${maternalPregnancies.id})`.mapWith(maternalMessages.createdAt),
    })
    .from(maternalPregnancies)
    .innerJoin(users, eq(users.id, maternalPregnancies.userId))
    .where(and(eq(maternalPregnancies.assignedDoctorId, doctorId), inArray(maternalPregnancies.status, ['active', 'postpartum'])))
    .orderBy(desc(maternalPregnancies.createdAt));
  const doctors = await doctorsById([doctorId]);
  return {
    items: rows.map((r) => ({
      ...serializePregnancy(r.pregnancy, doctors),
      patient: r.patient,
      openAlerts: Number(r.openAlerts),
      urgentOpenAlerts: Number(r.urgentOpenAlerts),
      hasUrgentAlert: Number(r.urgentOpenAlerts) > 0,
      /** Her messages nobody on the care team has answered yet. */
      waiting: Number(r.waiting),
      lastMessageAt: r.lastMessageAt ?? null,
    })),
  };
}

/** What a doctor sees of an alert: the reading and thresholds, never admin notes. */
const serializeDoctorAlert = (a: Alert) => ({
  id: a.id,
  source: a.source,
  kind: a.kind,
  severity: a.severity,
  status: a.status,
  message: a.message,
  details: a.details,
  createdAt: a.createdAt,
  acknowledgedAt: a.acknowledgedAt,
  escalatedAt: a.escalatedAt,
  resolvedAt: a.resolvedAt,
});

/**
 * One mother, for her assigned doctor: pregnancy, readings, alerts, diary,
 * check-up schedule (with her own visit notes) and their calls. Her name
 * only: like the rest of the doctor app, no phone number or email.
 */
export async function getDoctorPatient(doctorId: string, pregnancyId: string) {
  const [row] = await db
    .select({ pregnancy: maternalPregnancies, patient: { id: users.id, firstName: users.firstName, lastName: users.lastName } })
    .from(maternalPregnancies)
    .innerJoin(users, eq(users.id, maternalPregnancies.userId))
    .where(and(eq(maternalPregnancies.id, pregnancyId), eq(maternalPregnancies.assignedDoctorId, doctorId)))
    .limit(1);
  if (!row) throw notFound('Patient');
  const [visits, vitals, alerts, symptoms, doses, calls, doctors] = await Promise.all([
    db.select().from(maternalVisits).where(eq(maternalVisits.pregnancyId, pregnancyId)).orderBy(asc(maternalVisits.dueDate)),
    db.select().from(maternalVitals).where(eq(maternalVitals.pregnancyId, pregnancyId)).orderBy(desc(maternalVitals.measuredAt)).limit(60),
    db.select().from(maternalAlerts).where(eq(maternalAlerts.pregnancyId, pregnancyId)).orderBy(desc(maternalAlerts.createdAt)).limit(50),
    symptomsOfPregnancy(pregnancyId, 30),
    dosesOfPregnancy(pregnancyId, 50),
    callsWithDoctor(row.patient.id, doctorId),
    doctorsById([row.pregnancy.assignedDoctorId]),
  ]);
  return {
    ...serializePregnancy(row.pregnancy, doctors),
    patient: row.patient,
    visits: visits.map(serializeVisit),
    vitals: vitals.map(serializeVital),
    alerts: alerts.map(serializeDoctorAlert),
    symptoms,
    doses,
    calls,
  };
}

/** Only a doctor caring for this patient (assigned, or with a consultation) may set the high-risk flag. */
export async function setHighRisk(doctorId: string, pregnancyId: string, input: z.infer<typeof schemas.highRiskSchema>) {
  const [p] = await db.select().from(maternalPregnancies).where(eq(maternalPregnancies.id, pregnancyId)).limit(1);
  if (!p) throw notFound('Pregnancy');
  if (p.assignedDoctorId !== doctorId) {
    const [seen] = await db
      .select({ id: appointments.id })
      .from(appointments)
      .where(and(eq(appointments.userId, p.userId), eq(appointments.doctorId, doctorId)))
      .limit(1);
    if (!seen) throw forbidden('Only a doctor caring for this patient can change this');
  }
  await db
    .update(maternalPregnancies)
    .set({ isHighRisk: input.isHighRisk, highRiskNote: input.note ?? null, highRiskSetByDoctorId: doctorId, highRiskSetAt: new Date() })
    .where(eq(maternalPregnancies.id, pregnancyId));
  const [updated] = await db.select().from(maternalPregnancies).where(eq(maternalPregnancies.id, pregnancyId));
  return serializePregnancy(updated!, await doctorsById([updated!.assignedDoctorId]));
}

// ─── Public ──────────────────────────────────────────────────────────────────

export async function joinWaitlist(input: z.infer<typeof schemas.waitlistSchema>) {
  try {
    await db.insert(maternalWaitlist).values({
      id: newId(),
      email: input.email,
      name: input.name ?? null,
      country: input.country ?? null,
      source: input.source ?? 'website',
    });
    return { created: true };
  } catch (err) {
    if (isDuplicateKeyError(err)) return { created: false };
    throw err;
  }
}

const serializeContent = (c: typeof maternalContent.$inferSelect) => ({
  id: c.id,
  kind: c.kind,
  week: c.week,
  title: c.title,
  body: c.body,
  status: c.status,
  sortOrder: c.sortOrder,
  createdAt: c.createdAt,
  updatedAt: c.updatedAt,
});

export async function listPublishedContent(query: z.infer<typeof schemas.contentQuery>) {
  const filters: SQL[] = [eq(maternalContent.status, 'published')];
  if (query.kind) filters.push(eq(maternalContent.kind, query.kind));
  if (query.week) filters.push(eq(maternalContent.week, query.week));
  const rows = await db
    .select()
    .from(maternalContent)
    .where(and(...filters))
    .orderBy(asc(maternalContent.week), asc(maternalContent.sortOrder))
    .limit(200);
  return { items: rows.map(serializeContent) };
}

// ─── Admin ───────────────────────────────────────────────────────────────────

const patientCols = { id: users.id, firstName: users.firstName, lastName: users.lastName, email: users.email, phoneNumber: users.phoneNumber };

export async function adminListPatients(query: z.infer<typeof schemas.adminPatientsQuery>) {
  const filters: SQL[] = [];
  if (query.status) filters.push(eq(maternalPregnancies.status, query.status));
  if (query.highRisk) filters.push(eq(maternalPregnancies.isHighRisk, query.highRisk === 'true'));
  if (query.search) {
    const term = `%${query.search.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    filters.push(or(like(users.firstName, term), like(users.lastName, term), like(users.email, term))!);
  }
  const where = filters.length ? and(...filters) : undefined;
  const urgent = sql<number>`(select count(*) from maternal_alerts a where a.pregnancy_id = ${maternalPregnancies.id} and a.status in ('open','escalated') and a.severity = 'urgent')`;
  const rows = await db
    .select({
      pregnancy: maternalPregnancies,
      patient: patientCols,
      openAlerts: sql<number>`(select count(*) from maternal_alerts a where a.pregnancy_id = ${maternalPregnancies.id} and a.status in ('open','escalated'))`,
      urgentOpenAlerts: urgent,
    })
    .from(maternalPregnancies)
    .innerJoin(users, eq(users.id, maternalPregnancies.userId))
    .where(where)
    .orderBy(desc(urgent), desc(maternalPregnancies.createdAt))
    .limit(query.limit)
    .offset(query.offset);
  const [total] = await db
    .select({ value: count() })
    .from(maternalPregnancies)
    .innerJoin(users, eq(users.id, maternalPregnancies.userId))
    .where(where);
  const doctors = await doctorsById(rows.map((r) => r.pregnancy.assignedDoctorId));
  return {
    items: rows.map((r) => ({
      ...serializePregnancy(r.pregnancy, doctors),
      patient: r.patient,
      openAlerts: Number(r.openAlerts),
      urgentOpenAlerts: Number(r.urgentOpenAlerts),
    })),
    total: total?.value ?? 0,
    limit: query.limit,
    offset: query.offset,
  };
}

export async function adminGetPatient(pregnancyId: string) {
  const [row] = await db
    .select({ pregnancy: maternalPregnancies, patient: patientCols })
    .from(maternalPregnancies)
    .innerJoin(users, eq(users.id, maternalPregnancies.userId))
    .where(eq(maternalPregnancies.id, pregnancyId))
    .limit(1);
  if (!row) throw notFound('Maternal patient');
  const [visits, vitals, alerts] = await Promise.all([
    db.select().from(maternalVisits).where(eq(maternalVisits.pregnancyId, pregnancyId)).orderBy(asc(maternalVisits.dueDate)),
    db.select().from(maternalVitals).where(eq(maternalVitals.pregnancyId, pregnancyId)).orderBy(desc(maternalVitals.measuredAt)).limit(100),
    db.select().from(maternalAlerts).where(eq(maternalAlerts.pregnancyId, pregnancyId)).orderBy(desc(maternalAlerts.createdAt)).limit(100),
  ]);
  const doctors = await doctorsById([row.pregnancy.assignedDoctorId, row.pregnancy.highRiskSetByDoctorId, ...alerts.map((a) => a.assignedDoctorId)]);
  return {
    ...serializePregnancy(row.pregnancy, doctors),
    highRiskSetBy: row.pregnancy.highRiskSetByDoctorId ? (doctors.get(row.pregnancy.highRiskSetByDoctorId) ?? null) : null,
    patient: row.patient,
    visits: visits.map(serializeVisit),
    vitals: vitals.map(serializeVital),
    alerts: alerts.map((a) => serializeAdminAlert(a, doctors, null)),
  };
}

async function requireDoctor(doctorId: string) {
  const [d] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, doctorId), eq(users.role, 'doctor'))).limit(1);
  if (!d) throw badRequest('Unknown doctor', [{ path: 'doctorId', message: 'not a doctor' }]);
}

export async function adminAssignDoctor(pregnancyId: string, input: z.infer<typeof schemas.assignDoctorSchema>) {
  const [p] = await db.select({ id: maternalPregnancies.id }).from(maternalPregnancies).where(eq(maternalPregnancies.id, pregnancyId)).limit(1);
  if (!p) throw notFound('Maternal patient');
  if (input.assignedDoctorId) await requireDoctor(input.assignedDoctorId);
  await db.transaction(async (tx) => {
    await tx.update(maternalPregnancies).set({ assignedDoctorId: input.assignedDoctorId }).where(eq(maternalPregnancies.id, pregnancyId));
    // Unassigned open alerts go to the newly assigned doctor.
    if (input.assignedDoctorId) {
      await tx
        .update(maternalAlerts)
        .set({ assignedDoctorId: input.assignedDoctorId })
        .where(and(eq(maternalAlerts.pregnancyId, pregnancyId), isNull(maternalAlerts.assignedDoctorId), inArray(maternalAlerts.status, [...openStatuses])));
    }
  });
  return adminGetPatient(pregnancyId);
}

type PatientCols = { id: string; firstName: string | null; lastName: string | null; email: string; phoneNumber: string | null };

function serializeAdminAlert(a: Alert, doctors: Map<string, Doctor>, patient: PatientCols | null) {
  return {
    id: a.id,
    pregnancyId: a.pregnancyId,
    source: a.source,
    kind: a.kind,
    severity: a.severity,
    status: a.status,
    message: a.message,
    details: a.details,
    vitalId: a.vitalId,
    assignedDoctor: a.assignedDoctorId ? (doctors.get(a.assignedDoctorId) ?? null) : null,
    ...(patient ? { patient } : {}),
    adminNote: a.adminNote,
    acknowledgedAt: a.acknowledgedAt,
    escalatedAt: a.escalatedAt,
    resolvedAt: a.resolvedAt,
    createdAt: a.createdAt,
  };
}

export async function adminListAlerts(query: z.infer<typeof schemas.adminAlertsQuery>) {
  const filters: SQL[] = [];
  if (query.status) filters.push(eq(maternalAlerts.status, query.status));
  if (query.severity) filters.push(eq(maternalAlerts.severity, query.severity));
  const where = filters.length ? and(...filters) : undefined;
  const rows = await db
    .select({ alert: maternalAlerts, patient: patientCols })
    .from(maternalAlerts)
    .innerJoin(users, eq(users.id, maternalAlerts.userId))
    .where(where)
    .orderBy(
      sql`case when ${maternalAlerts.status} in ('open','escalated') then 0 else 1 end`,
      sql`case when ${maternalAlerts.severity} = 'urgent' then 0 else 1 end`,
      desc(maternalAlerts.createdAt),
    )
    .limit(query.limit)
    .offset(query.offset);
  const [total] = await db.select({ value: count() }).from(maternalAlerts).where(where);
  const doctors = await doctorsById(rows.map((r) => r.alert.assignedDoctorId));
  return {
    items: rows.map((r) => serializeAdminAlert(r.alert, doctors, r.patient)),
    total: total?.value ?? 0,
    limit: query.limit,
    offset: query.offset,
  };
}

async function loadAlert(id: string) {
  const [a] = await db.select().from(maternalAlerts).where(eq(maternalAlerts.id, id)).limit(1);
  if (!a) throw notFound('Alert');
  return a;
}

async function adminAlertView(id: string) {
  const [row] = await db
    .select({ alert: maternalAlerts, patient: patientCols })
    .from(maternalAlerts)
    .innerJoin(users, eq(users.id, maternalAlerts.userId))
    .where(eq(maternalAlerts.id, id));
  return serializeAdminAlert(row!.alert, await doctorsById([row!.alert.assignedDoctorId]), row!.patient);
}

export async function adminAcknowledgeAlert(adminId: string, id: string, note: string | null | undefined) {
  const a = await loadAlert(id);
  if (a.status === 'resolved') throw conflict('ALERT_RESOLVED', 'This alert is already resolved');
  if (a.status !== 'acknowledged') {
    await db
      .update(maternalAlerts)
      .set({ status: 'acknowledged', acknowledgedAt: new Date(), acknowledgedByAdminId: adminId, ...(note ? { adminNote: note } : {}) })
      .where(eq(maternalAlerts.id, id));
  }
  return adminAlertView(id);
}

export async function adminEscalateAlert(adminId: string, id: string, input: z.infer<typeof schemas.escalateSchema>) {
  const a = await loadAlert(id);
  if (a.status === 'resolved') throw conflict('ALERT_RESOLVED', 'This alert is already resolved');
  await requireDoctor(input.doctorId);
  await db
    .update(maternalAlerts)
    .set({
      status: 'escalated',
      assignedDoctorId: input.doctorId,
      escalatedAt: new Date(),
      escalatedByAdminId: adminId,
      ...(input.note ? { adminNote: input.note } : {}),
    })
    .where(eq(maternalAlerts.id, id));
  void notifyDoctor([id]);
  return adminAlertView(id);
}

export async function adminResolveAlert(id: string, note: string | null | undefined) {
  await loadAlert(id);
  await db
    .update(maternalAlerts)
    .set({ status: 'resolved', resolvedAt: new Date(), ...(note ? { adminNote: note } : {}) })
    .where(eq(maternalAlerts.id, id));
  return adminAlertView(id);
}

// Packages: rows in appointment_packages with programme = 'maternal', so booking and payment stay one code path.

export async function adminListPackages() {
  const items = await db
    .select()
    .from(appointmentPackages)
    .where(eq(appointmentPackages.programme, MATERNAL_PROGRAMME))
    .orderBy(appointmentPackages.sortOrder, appointmentPackages.amountUsd);
  return { items };
}

export async function adminCreatePackage(input: z.infer<typeof schemas.maternalPackageSchema>) {
  const id = newId();
  await db.insert(appointmentPackages).values({
    id,
    name: input.name,
    type: input.type,
    amountUsd: input.amountUsd,
    listAmountUsd: input.listAmountUsd ?? null,
    durationSeconds: input.durationMinutes * 60,
    description: input.description ?? null,
    features: input.features,
    sortOrder: input.sortOrder,
    isRecommended: input.isRecommended,
    badge: input.badge ?? null,
    isActive: input.isActive,
    programme: MATERNAL_PROGRAMME,
  });
  const [item] = await db.select().from(appointmentPackages).where(eq(appointmentPackages.id, id));
  return item;
}

export async function adminUpdatePackage(id: string, input: z.infer<typeof schemas.updateMaternalPackageSchema>) {
  const where = and(eq(appointmentPackages.id, id), eq(appointmentPackages.programme, MATERNAL_PROGRAMME));
  const [existing] = await db.select({ id: appointmentPackages.id }).from(appointmentPackages).where(where).limit(1);
  if (!existing) throw notFound('BumpCare package');
  const { durationMinutes, ...rest } = input;
  await db
    .update(appointmentPackages)
    .set({ ...rest, ...(durationMinutes === undefined ? {} : { durationSeconds: durationMinutes * 60 }) })
    .where(where);
  const [item] = await db.select().from(appointmentPackages).where(eq(appointmentPackages.id, id));
  return item;
}

/** Consultations booked with a BumpCare package, with their payment state (for the admin money views). */
export async function adminListAppointments(query: z.infer<typeof schemas.adminListQuery>) {
  const doctor = alias(users, 'maternal_doctor');
  const where = eq(appointmentPackages.programme, MATERNAL_PROGRAMME);
  const rows = await db
    .select({
      id: appointments.id,
      status: appointments.status,
      isPaid: appointments.isPaid,
      paidAt: appointments.paidAt,
      price: appointments.price,
      currency: appointments.currency,
      priceUsd: appointments.priceUsd,
      packageLabel: appointments.packageLabel,
      startTime: appointments.startTime,
      createdAt: appointments.createdAt,
      patient: { id: users.id, firstName: users.firstName, lastName: users.lastName, email: users.email },
      doctorId: appointments.doctorId,
      doctorFirstName: doctor.firstName,
      doctorLastName: doctor.lastName,
    })
    .from(appointments)
    .innerJoin(appointmentPackages, eq(appointmentPackages.id, appointments.packageId))
    .innerJoin(users, eq(users.id, appointments.userId))
    .leftJoin(doctor, eq(doctor.id, appointments.doctorId))
    .where(where)
    .orderBy(desc(appointments.createdAt))
    .limit(query.limit)
    .offset(query.offset);
  const [total] = await db
    .select({ value: count() })
    .from(appointments)
    .innerJoin(appointmentPackages, eq(appointmentPackages.id, appointments.packageId))
    .where(where);
  return {
    items: rows.map(({ doctorId, doctorFirstName, doctorLastName, ...r }) => ({
      ...r,
      doctor: doctorId ? { id: doctorId, firstName: doctorFirstName, lastName: doctorLastName } : null,
    })),
    total: total?.value ?? 0,
    limit: query.limit,
    offset: query.offset,
  };
}

export async function adminListContent() {
  const rows = await db.select().from(maternalContent).orderBy(asc(maternalContent.kind), asc(maternalContent.week), asc(maternalContent.sortOrder));
  return { items: rows.map(serializeContent) };
}

export async function adminCreateContent(input: z.infer<typeof schemas.contentSchema>) {
  const id = newId();
  await db.insert(maternalContent).values({ id, ...input, week: input.week ?? null });
  const [row] = await db.select().from(maternalContent).where(eq(maternalContent.id, id));
  return serializeContent(row!);
}

export async function adminUpdateContent(id: string, input: z.infer<typeof schemas.updateContentSchema>) {
  const [existing] = await db.select({ id: maternalContent.id }).from(maternalContent).where(eq(maternalContent.id, id)).limit(1);
  if (!existing) throw notFound('Content');
  await db.update(maternalContent).set(input).where(eq(maternalContent.id, id));
  const [row] = await db.select().from(maternalContent).where(eq(maternalContent.id, id));
  return serializeContent(row!);
}

export async function adminDeleteContent(id: string) {
  const [existing] = await db.select({ id: maternalContent.id }).from(maternalContent).where(eq(maternalContent.id, id)).limit(1);
  if (!existing) throw notFound('Content');
  await db.delete(maternalContent).where(eq(maternalContent.id, id));
}

export async function adminListWaitlist(query: z.infer<typeof schemas.adminListQuery>) {
  const items = await db.select().from(maternalWaitlist).orderBy(desc(maternalWaitlist.createdAt)).limit(query.limit).offset(query.offset);
  const [total] = await db.select({ value: count() }).from(maternalWaitlist);
  return { items, total: total?.value ?? 0, limit: query.limit, offset: query.offset };
}
