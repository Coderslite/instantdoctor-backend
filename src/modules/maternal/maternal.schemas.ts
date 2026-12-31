import { z } from 'zod';
import { MATERNAL_ALERT_SEVERITIES, MATERNAL_ALERT_STATUSES, MATERNAL_CONTENT_KINDS } from '../../db/schema/index.js';
import { isoDateTime } from '../../lib/validation.js';
import { appointmentPackageSchema } from '../admin/admin.schemas.js';

const isoDate = z.iso.date().meta({ example: '2027-03-14' });
const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const;
const id = z.string().min(1).max(36);
const list = { limit: z.coerce.number().int().min(1).max(100).default(20), offset: z.coerce.number().int().min(0).default(0) };

// ─── Patient ────────────────────────────────────────────────────────────────

/** Give the first day of the last period OR the due date; the other is computed. */
export const pregnancySchema = z
  .object({
    lmpDate: isoDate.optional(),
    dueDate: isoDate.optional(),
    parity: z.number().int().min(0).max(20).nullable().optional(),
    bloodGroup: z.enum(BLOOD_GROUPS).nullable().optional(),
    // What she tells the app about herself (0043). All optional; null clears.
    babyNickname: z.string().trim().max(60).nullable().optional(),
    birthFacility: z.string().trim().max(200).nullable().optional(),
    emergencyContacts: z
      .array(
        z
          .object({
            id: z.string().trim().min(1).max(40),
            name: z.string().trim().min(1).max(120),
            relationship: z.string().trim().max(60),
            phone: z.string().trim().min(3).max(32),
            isPrimary: z.boolean().default(false),
          })
          .strict(),
      )
      .max(5)
      .nullable()
      .optional(),
    conditions: z.array(z.string().trim().min(1).max(80)).max(20).nullable().optional(),
    pregnancyHistory: z.string().trim().max(1000).nullable().optional(),
    preferences: z
      .record(z.string().regex(/^[a-zA-Z_]{1,40}$/), z.union([z.string().max(120), z.boolean()]))
      .refine((v) => Object.keys(v).length <= 20, 'Too many preferences')
      .nullable()
      .optional(),
  })
  .strict()
  .refine((v) => !(v.lmpDate && v.dueDate), { message: 'Give lmpDate or dueDate, not both', path: ['dueDate'] });

export const deliverySchema = z
  .object({ deliveryDate: isoDate, notes: z.string().trim().max(1000).nullable().optional() })
  .strict();

export const updateVisitSchema = z
  .object({
    status: z.enum(['upcoming', 'completed', 'missed']),
    notes: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();

export const vitalSchema = z
  .object({
    systolic: z.number().int().min(50).max(300).optional(),
    diastolic: z.number().int().min(30).max(200).optional(),
    weightKg: z.number().min(25).max(300).optional(),
    glucoseMmol: z.number().min(1).max(40).optional(),
    fetalMovements: z.number().int().min(0).max(500).optional(),
    fetalMovementMinutes: z.number().int().min(1).max(720).optional(),
    measuredAt: isoDateTime().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .strict()
  .refine((v) => (v.systolic === undefined) === (v.diastolic === undefined), {
    message: 'Send systolic and diastolic together',
    path: ['diastolic'],
  })
  .refine((v) => v.fetalMovements === undefined || v.fetalMovementMinutes !== undefined, {
    message: 'fetalMovementMinutes is required with fetalMovements',
    path: ['fetalMovementMinutes'],
  })
  .refine(
    (v) => v.systolic !== undefined || v.weightKg !== undefined || v.glucoseMmol !== undefined || v.fetalMovements !== undefined,
    { message: 'Send at least one measurement' },
  );

export const vitalsQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) });

/** Red-flag symptoms reported from the BumpCare safety screen (client-defined keys). */
export const redFlagSchema = z
  .object({
    symptoms: z.array(z.string().trim().regex(/^[a-zA-Z_]{1,40}$/)).min(1).max(20),
    note: z.string().trim().max(500).nullable().optional(),
  })
  .strict();

/** Book a call with her doctor, included in BumpCare Plus (her assigned doctor, the admin's call type). */
export const memberBookingSchema = z
  .object({
    startTime: isoDateTime(),
    complaint: z.string().trim().max(5000).default(''),
    symptoms: z.array(z.string().trim().min(1).max(64)).max(20).default([]),
  })
  .strict();

export const rescheduleSchema = z.object({ startTime: isoDateTime() }).strict();
export const slotsQuery = z.object({ date: isoDate });

export const symptomSchema = z
  .object({
    mood: z.enum(['great', 'good', 'okay', 'low', 'anxious']),
    severity: z.enum(['none', 'mild', 'moderate', 'severe']),
    symptoms: z.array(z.string().trim().min(1).max(64)).max(30).default([]),
    notes: z.string().trim().max(1000).nullable().optional(),
    loggedAt: isoDateTime().optional(),
  })
  .strict();
export const symptomsQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(100) });

export const doseLogSchema = z
  .object({
    prescriptionItemId: z.string().trim().min(1).max(36),
    takenAt: isoDateTime().optional(),
  })
  .strict();
export const dosesQuery = z.object({
  since: isoDateTime().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export const birthPrepSchema = z
  .object({ done: z.record(z.string().regex(/^[a-zA-Z0-9_-]{1,40}\/[a-zA-Z0-9_-]{1,60}$/), z.boolean()) })
  .strict()
  .refine((v) => Object.keys(v.done).length <= 200, 'Too many items');

export const messageSchema = z
  .object({ body: z.string().trim().min(1).max(4000).optional(), fileId: id.optional() })
  .strict()
  .refine((v) => v.body || v.fileId, { message: 'Write a message or attach a file', path: ['body'] });
export const messagesQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(100),
  before: isoDateTime().optional(),
});
export const replySchema = z.object({ body: z.string().trim().min(1).max(4000) }).strict();

export const highRiskSchema = z
  .object({ isHighRisk: z.boolean(), note: z.string().trim().max(500).nullable().optional() })
  .strict();

// ─── Public ─────────────────────────────────────────────────────────────────

export const waitlistSchema = z
  .object({
    email: z.email().max(191).transform((v) => v.toLowerCase()),
    name: z.string().trim().min(1).max(120).nullable().optional(),
    country: z.string().trim().length(2).transform((v) => v.toUpperCase()).nullable().optional(),
    source: z.string().trim().regex(/^[a-zA-Z0-9_.-]{1,60}$/).optional(),
  })
  .strict();

export const contentQuery = z.object({
  kind: z.enum(MATERNAL_CONTENT_KINDS).optional(),
  week: z.coerce.number().int().min(1).max(45).optional(),
});

// ─── Admin ──────────────────────────────────────────────────────────────────

export const adminPatientsQuery = z.object({
  ...list,
  search: z.string().trim().max(120).optional(),
  highRisk: z.enum(['true', 'false']).optional(),
  status: z.enum(['active', 'postpartum', 'closed']).optional(),
});

export const assignDoctorSchema = z.object({ assignedDoctorId: id.nullable() }).strict();

export const adminAlertsQuery = z.object({
  ...list,
  status: z.enum(MATERNAL_ALERT_STATUSES).optional(),
  severity: z.enum(MATERNAL_ALERT_SEVERITIES).optional(),
});

export const alertNoteSchema = z.object({ note: z.string().trim().max(1000).nullable().optional() }).strict();
export const escalateSchema = z.object({ doctorId: id, note: z.string().trim().max(1000).nullable().optional() }).strict();

/** Same fields and validation as the Instant Doctor package editor; stored with programme = 'maternal'. */
export const maternalPackageSchema = appointmentPackageSchema;
/**
 * Partial update WITHOUT defaults. (Zod 4 `.partial()` re-applies `.default()`s,
 * which would silently reset isActive/sortOrder/isRecommended on a price edit.)
 */
const packageShape = appointmentPackageSchema.shape;
export const updateMaternalPackageSchema = z
  .object({
    name: packageShape.name.optional(),
    type: packageShape.type.optional(),
    amountUsd: packageShape.amountUsd.optional(),
    listAmountUsd: packageShape.listAmountUsd,
    durationMinutes: packageShape.durationMinutes.optional(),
    description: packageShape.description,
    features: packageShape.features.optional(),
    sortOrder: z.coerce.number().int().min(0).max(10_000).optional(),
    isRecommended: z.boolean().optional(),
    badge: packageShape.badge,
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'At least one field is required');

export const contentSchema = z
  .object({
    kind: z.enum(MATERNAL_CONTENT_KINDS),
    week: z.number().int().min(1).max(45).nullable().optional(),
    title: z.string().trim().min(1).max(200),
    body: z.string().trim().min(1).max(20_000),
    status: z.enum(['draft', 'published']).default('draft'),
    sortOrder: z.number().int().min(0).max(10_000).default(0),
  })
  .strict();
export const updateContentSchema = z
  .object({
    kind: z.enum(MATERNAL_CONTENT_KINDS).optional(),
    week: z.number().int().min(1).max(45).nullable().optional(),
    title: z.string().trim().min(1).max(200).optional(),
    body: z.string().trim().min(1).max(20_000).optional(),
    status: z.enum(['draft', 'published']).optional(),
    sortOrder: z.number().int().min(0).max(10_000).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'At least one field is required');

export const adminListQuery = z.object(list);

export const conversationsQuery = z.object({
  ...list,
  /** Only threads with messages from the mother nobody has answered yet. */
  waiting: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
});
export const adminSubscriptionsQuery = z.object({ ...list, status: z.enum(['member', 'all']).default('all') });
export const grantSchema = z.object({ userId: id }).strict();

// ─── Memories (her private memory book) ─────────────────────────────────────

export const MEMORY_PHOTOS_MAX = 10;
const memoryFields = {
  about: z.enum(['me', 'baby', 'us']),
  title: z.string().trim().min(1).max(120),
  note: z.string().trim().max(5000).nullable(),
  /** The day it happened. Defaults to today. Never in the future. */
  happenedOn: isoDate,
  /** Her uploads with purpose `memory_photo`, in order. */
  photoFileIds: z.array(id).max(MEMORY_PHOTOS_MAX),
  isFavourite: z.boolean(),
};
export const memorySchema = z
  .object({
    ...memoryFields,
    about: memoryFields.about.default('me'),
    note: memoryFields.note.optional(),
    happenedOn: isoDate.optional(),
    photoFileIds: memoryFields.photoFileIds.default([]),
    isFavourite: memoryFields.isFavourite.default(false),
  })
  .strict();
export const memoryUpdateSchema = z
  .object(memoryFields)
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');
export const memoriesQuery = z.object({
  ...list,
  limit: z.coerce.number().int().min(1).max(100).default(50),
  about: z.enum(['me', 'baby', 'us']).optional(),
  favourites: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
});
