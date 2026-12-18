import { and, asc, count, desc, eq, inArray, like, max, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, type Executor } from '../../db/client.js';
import { appSettings, doctorProfiles, maternalPregnancies, users } from '../../db/schema/index.js';
import { logger } from '../../lib/logger.js';

/**
 * Who a new Mama Cares mother is assigned to. Stored in the existing
 * `app_settings` table under its own key (no migration); admins change it
 * without a deploy.
 *
 * `specialties` empty (today): every doctor takes a turn. Once obstetricians
 * join, set e.g. ["Obstetric", "Gynae"] and only doctors whose
 * specialization contains one of them take turns. If none match, it falls
 * back to every doctor so no mother is left without one.
 */
export const MATERNAL_ASSIGNMENT_KEY = 'maternal_assignment';

export const assignmentSettingsSchema = z
  .object({
    specialties: z.array(z.string().trim().min(2).max(64)).max(20).default([]),
  })
  .strict();
export type AssignmentSettings = z.infer<typeof assignmentSettingsSchema>;

export async function getAssignmentSettings(exec: Executor = db): Promise<AssignmentSettings> {
  const [row] = await exec.select().from(appSettings).where(eq(appSettings.key, MATERNAL_ASSIGNMENT_KEY)).limit(1);
  const parsed = assignmentSettingsSchema.safeParse(row?.value ?? {});
  return parsed.success ? parsed.data : assignmentSettingsSchema.parse({});
}

export async function setAssignmentSettings(next: AssignmentSettings): Promise<AssignmentSettings> {
  await db
    .insert(appSettings)
    .values({ key: MATERNAL_ASSIGNMENT_KEY, value: next })
    .onDuplicateKeyUpdate({ set: { value: next } });
  return next;
}

/**
 * Rotation among doctors open for booking (`doctor_profiles.is_available`,
 * set by admins); only if none is open does it fall back to any doctor, so
 * no mother is left without one. Within that: the doctor caring for the
 * fewest current mothers; ties
 * go to whoever was assigned longest ago (never-assigned first), then by id
 * so the choice is stable. Returns null when there are no doctors at all.
 */
export async function pickDoctorForNewMother(exec: Executor = db): Promise<string | null> {
  const { specialties } = await getAssignmentSettings(exec);
  const pick = async (filterBySpecialty: boolean) => {
    const load = exec
      .select({
        doctorId: maternalPregnancies.assignedDoctorId,
        current: count().as('current'),
        lastAssignedAt: max(maternalPregnancies.createdAt).as('last_assigned_at'),
      })
      .from(maternalPregnancies)
      .where(inArray(maternalPregnancies.status, ['active', 'postpartum']))
      .groupBy(maternalPregnancies.assignedDoctorId)
      .as('load');
    const [row] = await exec
      .select({ id: users.id })
      .from(users)
      .innerJoin(doctorProfiles, eq(doctorProfiles.userId, users.id))
      .leftJoin(load, eq(load.doctorId, users.id))
      .where(
        and(
          eq(users.role, 'doctor'),
          eq(users.registrationStatus, 'active'),
          filterBySpecialty
            ? or(...specialties.map((s) => like(doctorProfiles.specialization, `%${s}%`)))
            : undefined,
        ),
      )
      .orderBy(
        desc(doctorProfiles.isAvailable),
        asc(sql`coalesce(${load.current}, 0)`),
        asc(sql`coalesce(${load.lastAssignedAt}, '1970-01-01')`),
        asc(users.id),
      )
      .limit(1);
    return row?.id ?? null;
  };

  if (specialties.length) {
    const specialist = await pick(true);
    if (specialist) return specialist;
    logger.warn({ specialties }, 'maternal assignment: no doctor matches the specialties; using every doctor');
  }
  return pick(false);
}
