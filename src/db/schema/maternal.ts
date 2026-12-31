import {
  boolean,
  date,
  decimal,
  index,
  int,
  json,
  mysqlEnum,
  mysqlTable,
  text,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';
import { createdAt, id, timestamp, updatedAt } from '../columns.js';
import { appointments } from './appointments.js';
import { admins, users } from './users.js';

/**
 * BumpCare (maternal care). Every table here is new and owned by
 * src/modules/maternal; no Instant Doctor table or column is changed.
 * Clinical care is delivered by doctors only: every clinician id here is a
 * `users` row with role = 'doctor'.
 */

export interface EmergencyContact {
  id: string;
  name: string;
  relationship: string;
  phone: string;
  isPrimary: boolean;
}

/** `active` = pregnant; `postpartum` = delivered, post-delivery checks running; `closed` = finished. */
export const PREGNANCY_STATUSES = ['active', 'postpartum', 'closed'] as const;
export type PregnancyStatus = (typeof PREGNANCY_STATUSES)[number];

export const maternalPregnancies = mysqlTable(
  'maternal_pregnancies',
  {
    id: id('id').primaryKey(),
    userId: id('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: mysqlEnum('status', PREGNANCY_STATUSES).notNull().default('active'),
    /** Exactly one of these is stored (what the patient gave); the other is computed. */
    lmpDate: date('lmp_date', { mode: 'string' }),
    dueDate: date('due_date', { mode: 'string' }),
    parity: int('parity'),
    bloodGroup: varchar('blood_group', { length: 8 }),
    /** Set only by a doctor (role = doctor), never by the patient or an admin. */
    isHighRisk: boolean('is_high_risk').notNull().default(false),
    highRiskNote: varchar('high_risk_note', { length: 500 }),
    highRiskSetByDoctorId: id('high_risk_set_by_doctor_id').references(() => users.id, { onDelete: 'set null' }),
    highRiskSetAt: timestamp('high_risk_set_at'),
    /** Her doctor: assigned in rotation when the pregnancy is created; admins can reassign. */
    assignedDoctorId: id('assigned_doctor_id').references(() => users.id, { onDelete: 'set null' }),
    deliveryDate: date('delivery_date', { mode: 'string' }),
    deliveryNotes: varchar('delivery_notes', { length: 1000 }),
    // ── Added in 0043 (all nullable): what she tells the app about herself. ──
    babyNickname: varchar('baby_nickname', { length: 60 }),
    /** Where she gets antenatal care and plans to give birth, as she typed it. */
    birthFacility: varchar('birth_facility', { length: 200 }),
    /** [{ id, name, relationship, phone, isPrimary }] */
    emergencyContacts: json('emergency_contacts').$type<EmergencyContact[]>(),
    /** Existing conditions she ticked, e.g. "Anaemia". */
    conditions: json('conditions').$type<string[]>(),
    pregnancyHistory: varchar('pregnancy_history', { length: 1000 }),
    /** Birth-prep checklist ticks: { "<section>/<item>": true }. */
    birthPrep: json('birth_prep').$type<Record<string, boolean>>(),
    /** Contact and consultation preferences. */
    preferences: json('preferences').$type<Record<string, string | boolean>>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('maternal_pregnancies_user_idx').on(t.userId, t.status),
    index('maternal_pregnancies_doctor_idx').on(t.assignedDoctorId),
  ],
);

export const MATERNAL_VISIT_PHASES = ['antenatal', 'postpartum'] as const;
export const MATERNAL_VISIT_STATUSES = ['upcoming', 'completed', 'missed', 'cancelled'] as const;
export type MaternalVisitStatus = (typeof MATERNAL_VISIT_STATUSES)[number];

/** Antenatal schedule and postpartum checks, generated from the clinical config. */
export const maternalVisits = mysqlTable(
  'maternal_visits',
  {
    id: id('id').primaryKey(),
    pregnancyId: id('pregnancy_id')
      .notNull()
      .references(() => maternalPregnancies.id, { onDelete: 'cascade' }),
    phase: mysqlEnum('phase', MATERNAL_VISIT_PHASES).notNull(),
    /** e.g. `anc_w12`, `postpartum_1_week`. */
    kind: varchar('kind', { length: 40 }).notNull(),
    label: varchar('label', { length: 120 }).notNull(),
    weekOfPregnancy: int('week_of_pregnancy'),
    dueDate: date('due_date', { mode: 'string' }).notNull(),
    status: mysqlEnum('status', MATERNAL_VISIT_STATUSES).notNull().default('upcoming'),
    completedAt: timestamp('completed_at'),
    notes: varchar('notes', { length: 1000 }),
    /** Optional link to a doctor consultation booked for this visit. */
    appointmentId: id('appointment_id').references(() => appointments.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('maternal_visits_pregnancy_idx').on(t.pregnancyId, t.dueDate)],
);

/** Patient-entered maternal measurements. Kept apart from `vital_readings` so they never appear in Instant Doctor care plans or shared care summaries. */
export const maternalVitals = mysqlTable(
  'maternal_vitals',
  {
    id: id('id').primaryKey(),
    pregnancyId: id('pregnancy_id')
      .notNull()
      .references(() => maternalPregnancies.id, { onDelete: 'cascade' }),
    userId: id('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    systolic: int('systolic'),
    diastolic: int('diastolic'),
    weightKg: decimal('weight_kg', { precision: 5, scale: 2, mode: 'number' }),
    glucoseMmol: decimal('glucose_mmol', { precision: 4, scale: 1, mode: 'number' }),
    fetalMovements: int('fetal_movements'),
    fetalMovementMinutes: int('fetal_movement_minutes'),
    measuredAt: timestamp('measured_at').notNull(),
    note: varchar('note', { length: 500 }),
    createdAt: createdAt(),
  },
  (t) => [index('maternal_vitals_pregnancy_measured_idx').on(t.pregnancyId, t.measuredAt)],
);

export const MATERNAL_ALERT_SOURCES = ['vital', 'red_flag'] as const;
export const MATERNAL_ALERT_SEVERITIES = ['urgent', 'attention'] as const;
export const MATERNAL_ALERT_STATUSES = ['open', 'acknowledged', 'escalated', 'resolved'] as const;
export type MaternalAlertSeverity = (typeof MATERNAL_ALERT_SEVERITIES)[number];
export type MaternalAlertStatus = (typeof MATERNAL_ALERT_STATUSES)[number];

/**
 * A reading or reported symptom that crossed a configured review threshold.
 * An alert asks a doctor to review; it never states a diagnosis.
 */
export const maternalAlerts = mysqlTable(
  'maternal_alerts',
  {
    id: id('id').primaryKey(),
    pregnancyId: id('pregnancy_id')
      .notNull()
      .references(() => maternalPregnancies.id, { onDelete: 'cascade' }),
    userId: id('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    vitalId: id('vital_id').references(() => maternalVitals.id, { onDelete: 'set null' }),
    source: mysqlEnum('source', MATERNAL_ALERT_SOURCES).notNull(),
    /** e.g. `blood_pressure`, `weight_gain`, `fetal_movement`, `glucose`, `red_flag`. */
    kind: varchar('kind', { length: 40 }).notNull(),
    severity: mysqlEnum('severity', MATERNAL_ALERT_SEVERITIES).notNull(),
    message: varchar('message', { length: 500 }).notNull(),
    /** Values and thresholds that triggered the alert, including the clinical sign-off status at the time. */
    details: json('details').$type<Record<string, unknown>>().notNull(),
    assignedDoctorId: id('assigned_doctor_id').references(() => users.id, { onDelete: 'set null' }),
    status: mysqlEnum('status', MATERNAL_ALERT_STATUSES).notNull().default('open'),
    acknowledgedByAdminId: id('acknowledged_by_admin_id').references(() => admins.id, { onDelete: 'set null' }),
    acknowledgedAt: timestamp('acknowledged_at'),
    escalatedByAdminId: id('escalated_by_admin_id').references(() => admins.id, { onDelete: 'set null' }),
    escalatedAt: timestamp('escalated_at'),
    resolvedAt: timestamp('resolved_at'),
    adminNote: varchar('admin_note', { length: 1000 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('maternal_alerts_queue_idx').on(t.status, t.severity, t.createdAt),
    index('maternal_alerts_pregnancy_idx').on(t.pregnancyId, t.createdAt),
    index('maternal_alerts_doctor_idx').on(t.assignedDoctorId, t.status),
  ],
);

export const MATERNAL_CONTENT_KINDS = ['baby_week', 'daily_tip'] as const;

/** Admin-written maternal content (baby development by week, daily tips). Articles use the blog. */
export const maternalContent = mysqlTable(
  'maternal_content',
  {
    id: id('id').primaryKey(),
    kind: mysqlEnum('kind', MATERNAL_CONTENT_KINDS).notNull(),
    week: int('week'),
    title: varchar('title', { length: 200 }).notNull(),
    body: text('body').notNull(),
    status: mysqlEnum('status', ['draft', 'published']).notNull().default('draft'),
    sortOrder: int('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('maternal_content_kind_idx').on(t.kind, t.status, t.week)],
);

/** Public "tell me when BumpCare launches" list. Separate from the pharmacy-delivery `waitlist_entries`. */
export const maternalWaitlist = mysqlTable(
  'maternal_waitlist',
  {
    id: id('id').primaryKey(),
    email: varchar('email', { length: 191 }).notNull(),
    name: varchar('name', { length: 120 }),
    country: varchar('country', { length: 2 }),
    /** Where the sign-up came from, e.g. `website`, `app`, a utm source. */
    source: varchar('source', { length: 60 }).notNull().default('website'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('maternal_waitlist_email_uq').on(t.email)],
);

// ─── Added in 0043: symptom diary, doctor chat, BumpCare Plus ─────────────

export const MATERNAL_MOODS = ['great', 'good', 'okay', 'low', 'anxious'] as const;
export const MATERNAL_SYMPTOM_SEVERITIES = ['none', 'mild', 'moderate', 'severe'] as const;

/** Her symptom diary. Her doctor can read it; it raises no alerts (danger signs use maternal_alerts). */
export const maternalSymptoms = mysqlTable(
  'maternal_symptoms',
  {
    id: id('id').primaryKey(),
    pregnancyId: id('pregnancy_id')
      .notNull()
      .references(() => maternalPregnancies.id, { onDelete: 'cascade' }),
    userId: id('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    mood: mysqlEnum('mood', MATERNAL_MOODS).notNull(),
    severity: mysqlEnum('severity', MATERNAL_SYMPTOM_SEVERITIES).notNull(),
    symptoms: json('symptoms').$type<string[]>().notNull(),
    notes: varchar('notes', { length: 1000 }),
    loggedAt: timestamp('logged_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('maternal_symptoms_pregnancy_idx').on(t.pregnancyId, t.loggedAt)],
);

/** `patient` = the mother; `doctor` = a users row with role doctor; `staff` = an admin replying for the care team. */
export const MATERNAL_SENDER_KINDS = ['patient', 'doctor', 'staff'] as const;
export type MaternalSenderKind = (typeof MATERNAL_SENDER_KINDS)[number];

/** Her standing chat with her doctor (one thread per pregnancy). Separate from per-appointment `appointment_messages`. */
export const maternalMessages = mysqlTable(
  'maternal_messages',
  {
    id: id('id').primaryKey(),
    pregnancyId: id('pregnancy_id')
      .notNull()
      .references(() => maternalPregnancies.id, { onDelete: 'cascade' }),
    senderKind: mysqlEnum('sender_kind', MATERNAL_SENDER_KINDS).notNull(),
    /** The mother or doctor (users), when senderKind is patient or doctor. */
    senderUserId: id('sender_user_id').references(() => users.id, { onDelete: 'set null' }),
    /** The admin, when senderKind is staff. */
    senderAdminId: id('sender_admin_id').references(() => admins.id, { onDelete: 'set null' }),
    body: text('body'),
    /** An uploaded file (files table), e.g. a test result photo. */
    fileId: id('file_id'),
    /** When the other side read it: the mother for doctor/staff messages, the care team for hers. */
    readAt: timestamp('read_at'),
    createdAt: createdAt(),
  },
  (t) => [index('maternal_messages_pregnancy_idx').on(t.pregnancyId, t.createdAt)],
);

export const MATERNAL_SUBSCRIPTION_STATUSES = ['trialing', 'active', 'cancelled', 'expired'] as const;

/**
 * BumpCare Plus: talking to her doctor (chat and calls). One row per mother.
 * Paid with payments.purpose = 'maternal_subscription'; admins can also grant it.
 */
export const maternalSubscriptions = mysqlTable(
  'maternal_subscriptions',
  {
    id: id('id').primaryKey(),
    userId: id('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: mysqlEnum('status', MATERNAL_SUBSCRIPTION_STATUSES).notNull(),
    trialStartedAt: timestamp('trial_started_at'),
    trialEndsAt: timestamp('trial_ends_at'),
    currentPeriodStart: timestamp('current_period_start'),
    currentPeriodEnd: timestamp('current_period_end'),
    /** She cancelled: access continues until currentPeriodEnd, then no renewal. */
    cancelledAt: timestamp('cancelled_at'),
    callsUsedInPeriod: int('calls_used_in_period').notNull().default(0),
    /** Set when an admin granted the membership instead of a payment. */
    grantedByAdminId: id('granted_by_admin_id').references(() => admins.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('maternal_subscriptions_user_uq').on(t.userId), index('maternal_subscriptions_status_idx').on(t.status, t.currentPeriodEnd)],
);

export const MATERNAL_MEMORY_ABOUT = ['me', 'baby', 'us'] as const;
export type MaternalMemoryAbout = (typeof MATERNAL_MEMORY_ABOUT)[number];

/**
 * Her private memory book: moments from her pregnancy and her baby's first
 * days, with photos. Only she can see them (not her doctor). Photos are
 * private `files` rows with purpose `memory_photo`.
 */
export const maternalMemories = mysqlTable(
  'maternal_memories',
  {
    id: id('id').primaryKey(),
    userId: id('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    pregnancyId: id('pregnancy_id').references(() => maternalPregnancies.id, { onDelete: 'set null' }),
    about: mysqlEnum('about', MATERNAL_MEMORY_ABOUT).notNull().default('me'),
    title: varchar('title', { length: 120 }).notNull(),
    note: text('note'),
    /** Her pregnancy week on that day, worked out by the server. Null after the birth or without a due date. */
    week: int('week'),
    happenedOn: date('happened_on', { mode: 'string' }).notNull(),
    photoFileIds: json('photo_file_ids').$type<string[]>().notNull(),
    isFavourite: boolean('is_favourite').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('maternal_memories_user_idx').on(t.userId, t.happenedOn)],
);

// ─── Added in 0051: medicine dose log ───────────────────────────────────────

/**
 * Each time she logs taking a medicine from one of her prescriptions.
 * `prescription_item_id` points at Instant Doctor's prescription_items without a
 * foreign key, so that table and its deletes are untouched; the name is kept
 * so the log still reads after a prescription is gone.
 */
export const maternalDoseLogs = mysqlTable(
  'maternal_dose_logs',
  {
    id: id('id').primaryKey(),
    pregnancyId: id('pregnancy_id')
      .notNull()
      .references(() => maternalPregnancies.id, { onDelete: 'cascade' }),
    userId: id('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    prescriptionItemId: id('prescription_item_id').notNull(),
    medicineName: varchar('medicine_name', { length: 255 }).notNull(),
    takenAt: timestamp('taken_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('maternal_dose_logs_pregnancy_idx').on(t.pregnancyId, t.takenAt),
    index('maternal_dose_logs_item_idx').on(t.prescriptionItemId, t.takenAt),
  ],
);
