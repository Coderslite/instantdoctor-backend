import type { NextFunction, Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { env, isTest } from '../../config/env.js';
import { db } from '../../db/client.js';
import { appSettings } from '../../db/schema/index.js';
import { AppError } from '../../lib/errors.js';

/**
 * Runtime switches for each Mama Cares surface, stored in the existing
 * `app_settings` table under its own key (no migration, and the public
 * GET /settings document is untouched). Admins flip them without a deploy.
 * MATERNAL_ENABLED=false in the environment overrides all of them.
 */
export const MATERNAL_FLAGS_KEY = 'maternal_flags';

export const maternalFlagsSchema = z.object({
  /** Mama Cares app endpoints (pregnancy, vitals, alerts, booking). */
  app: z.boolean().default(false),
  /** Admin Maternal section endpoints. */
  admin: z.boolean().default(false),
  /** Landing site Mama Cares page (read by the website). */
  landing: z.boolean().default(false),
  /** Public Mama Cares waitlist sign-ups. */
  waitlist: z.boolean().default(false),
  /**
   * Push assigned doctors when an alert is raised. Off until the doctor app is
   * confirmed to handle the `maternal_alert` push type safely.
   */
  notifyDoctors: z.boolean().default(false),
  /** Her private memory book (photos and notes). */
  memories: z.boolean().default(true),
});
export type MaternalFlags = z.infer<typeof maternalFlagsSchema>;
export type MaternalFlag = keyof MaternalFlags;

// No defaults here: a change names only the switches it changes, and the rest keep their value.
// (`.partial()` on the schema above would fill every missing switch with its `false` default.)
export const updateMaternalFlagsSchema = z
  .object({
    app: z.boolean().optional(),
    admin: z.boolean().optional(),
    landing: z.boolean().optional(),
    waitlist: z.boolean().optional(),
    notifyDoctors: z.boolean().optional(),
    memories: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'At least one flag is required');

const ALL_OFF: MaternalFlags = maternalFlagsSchema.parse({});
const CACHE_MS = isTest ? 0 : 15_000;
let cache: { value: MaternalFlags; at: number } | null = null;

export const maternalKillSwitchOn = () => !env.MATERNAL_ENABLED;

export async function getMaternalFlags(): Promise<MaternalFlags> {
  if (maternalKillSwitchOn()) return ALL_OFF;
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, MATERNAL_FLAGS_KEY)).limit(1);
  const parsed = maternalFlagsSchema.safeParse(row?.value ?? {});
  const value = parsed.success ? parsed.data : ALL_OFF;
  cache = { value, at: Date.now() };
  return value;
}

export async function setMaternalFlags(patch: Partial<MaternalFlags>): Promise<MaternalFlags> {
  const next = { ...(await getMaternalFlags()), ...patch };
  await db
    .insert(appSettings)
    .values({ key: MATERNAL_FLAGS_KEY, value: next })
    .onDuplicateKeyUpdate({ set: { value: next } });
  cache = null;
  return getMaternalFlags();
}

const disabled = () => new AppError(404, 'FEATURE_DISABLED', 'This feature is not available');

/** 404 FEATURE_DISABLED unless the kill-switch is off and the given surface flag is on. */
export const requireMaternalFlag =
  (flag?: MaternalFlag) => async (_req: Request, _res: Response, next: NextFunction) => {
    if (maternalKillSwitchOn()) throw disabled();
    if (flag && !(await getMaternalFlags())[flag]) throw disabled();
    next();
  };
