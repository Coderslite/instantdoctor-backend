import type { NextFunction, Request, Response } from 'express';
import { and, count, eq, gt, lte } from 'drizzle-orm';
import { z } from 'zod';
import { db, type Executor, type Tx } from '../../db/client.js';
import { admins, appSettings, communityModeratorRoster } from '../../db/schema/index.js';
import { AppError } from '../../lib/errors.js';
import { COMMUNITY_CONFIG } from './community.config.js';

/**
 * Runtime switches, stored in `app_settings` under their own key (no
 * migration; GET /settings is untouched). Never cached: the kill switch must
 * stop the very next request on every server process.
 */
export const COMMUNITY_FLAGS_KEY = 'community_flags';

export const communityFlagsSchema = z.object({
  /** Everything: off means every /community route answers 404. */
  community: z.boolean().default(false),
  /** New posts, replies, votes, polls and questions. Reading stays on. */
  community_posting: z.boolean().default(false),
  community_doctor_sessions: z.boolean().default(false),
  /**
   * Photos on posts and replies. Nothing screens pictures automatically, so
   * off until the owner turns it on; turning it off also hides every photo.
   */
  community_photos: z.boolean().default(false),
  /** Emoji reactions on posts and replies. */
  community_reactions: z.boolean().default(true),
  /** Saving posts and resharing posts from public groups. */
  community_sharing: z.boolean().default(true),
  /** On = posting is closed for everyone, whatever else is set. */
  community_kill_switch: z.boolean().default(false),
});
export type CommunityFlags = z.infer<typeof communityFlagsSchema>;
export type CommunityFlag = keyof CommunityFlags;

export const updateCommunityFlagsSchema = z
  .object({
    community: z.boolean().optional(),
    community_posting: z.boolean().optional(),
    community_doctor_sessions: z.boolean().optional(),
    community_photos: z.boolean().optional(),
    community_reactions: z.boolean().optional(),
    community_sharing: z.boolean().optional(),
    community_kill_switch: z.boolean().optional(),
    reason: z.string().trim().min(3).max(1000),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 1, 'At least one switch is required');

const ALL_OFF = communityFlagsSchema.parse({});
/** Unreadable switches: everything off and posting closed. */
const FAIL_SAFE: CommunityFlags = { ...ALL_OFF, community_kill_switch: true };

export async function getCommunityFlags(executor: Executor = db): Promise<CommunityFlags> {
  const [row] = await executor.select().from(appSettings).where(eq(appSettings.key, COMMUNITY_FLAGS_KEY)).limit(1);
  if (!row) return ALL_OFF;
  const parsed = communityFlagsSchema.safeParse(row.value);
  return parsed.success ? parsed.data : FAIL_SAFE;
}

export async function setCommunityFlags(tx: Tx, patch: Partial<CommunityFlags>): Promise<{ before: CommunityFlags; after: CommunityFlags }> {
    const [row] = await tx.select().from(appSettings).where(eq(appSettings.key, COMMUNITY_FLAGS_KEY)).for('update');
    const current = communityFlagsSchema.safeParse(row?.value ?? {});
    const before = current.success ? current.data : FAIL_SAFE;
    const next = { ...before, ...patch };
    await tx.insert(appSettings).values({ key: COMMUNITY_FLAGS_KEY, value: next }).onDuplicateKeyUpdate({ set: { value: next } });
    return { before, after: next };
}

export async function onDutyNow(now = new Date()) {
  return db
    .selectDistinct({ id: admins.id, name: admins.name, email: admins.email })
    .from(communityModeratorRoster)
    .innerJoin(admins, eq(admins.id, communityModeratorRoster.adminId))
    .where(and(eq(admins.status, 'active'), lte(communityModeratorRoster.startsAt, now), gt(communityModeratorRoster.endsAt, now)));
}

async function nobodyOnDuty(executor: Executor, now = new Date()) {
  const [row] = await executor
    .select({ n: count() })
    .from(communityModeratorRoster)
    .innerJoin(admins, eq(admins.id, communityModeratorRoster.adminId))
    .where(and(eq(admins.status, 'active'), lte(communityModeratorRoster.startsAt, now), gt(communityModeratorRoster.endsAt, now)));
  return (row?.n ?? 0) === 0;
}

export type PostingClosedBy = 'kill_switch' | 'posting_off' | 'nobody_on_duty';

/** Why posting is closed right now, or null when it is open. */
export async function postingClosedBy(flags?: CommunityFlags, executor: Executor = db): Promise<PostingClosedBy | null> {
  const f = flags ?? (await getCommunityFlags(executor));
  if (f.community_kill_switch) return 'kill_switch';
  if (!f.community_posting) return 'posting_off';
  if (COMMUNITY_CONFIG.readOnlyWhenNobodyOnDuty && (await nobodyOnDuty(executor))) return 'nobody_on_duty';
  return null;
}

const postingClosed = () => new AppError(403, 'POSTING_CLOSED', 'Posting is closed for now. You can still read.');

/** Inside a transaction pass it: taking a second connection there could use up the pool the whole backend shares. */
export async function assertPostingOpen(executor: Executor = db) {
  if (await postingClosedBy(undefined, executor)) throw postingClosed();
}

/** Staff and doctors write while member posting is off (to set things up), but never past the kill switch. */
export async function assertKillSwitchOff(executor: Executor = db) {
  if ((await getCommunityFlags(executor)).community_kill_switch) throw postingClosed();
}

const disabled = () => new AppError(404, 'FEATURE_DISABLED', 'This feature is not available');

/** 404 FEATURE_DISABLED unless `community` (and the given flag) is on. */
export const requireCommunity = (flag?: CommunityFlag) => async (_req: Request, _res: Response, next: NextFunction) => {
  const flags = await getCommunityFlags();
  if (!flags.community || (flag && !flags[flag])) throw disabled();
  next();
};
