import { and, eq, gt, sql } from 'drizzle-orm';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { db, type Executor, type Tx } from '../../db/client.js';
import { appSettings, maternalSubscriptions, users } from '../../db/schema/index.js';
import { AppError, conflict, notFound } from '../../lib/errors.js';
import { isDuplicateKeyError } from '../../lib/db-errors.js';
import { newId } from '../../lib/ids.js';
import { currentUser } from '../../middleware/authenticate.js';
import { AFRICAN_COUNTRIES } from '../pricing/pricing.service.js';

/**
 * Mama Cares Plus: the paid part of Mama Cares (owner, 2026-12-17). Only talking
 * to her doctor is paid (chat and calls); safety, logging and the guide stay free.
 *
 * Plan settings live in `app_settings` under their own key, so admins change the
 * price, trial, call allowance, doctor pay per call and call hours without a deploy.
 * The defaults are placeholders until the owner sets them.
 */
export const MATERNAL_PLAN_KEY = 'maternal_plan';

const hour = z.number().int().min(0).max(24);

/**
 * Features the admin can put behind Mama Cares Plus, or leave free (owner,
 * 2026-12-22). Locking a feature stops new use only: what she already saved
 * stays hers to read and delete. Safety tools (help now, warning signs,
 * readings, kicks, contractions) are never on this list and stay free.
 * Calls with the doctor are always part of Plus: each call uses the plan's
 * allowance and pays the doctor from it.
 */
export const PLAN_FEATURES = {
  doctor_chat: 'Messaging your doctor',
  assistant: 'The Mama Cares assistant',
  memories: 'Adding memories',
  birth_prep: 'Birth prep',
  community: 'Posting, replying and reacting in the community',
} as const;
export type PlanFeature = keyof typeof PLAN_FEATURES;
const planFeature = z.enum(Object.keys(PLAN_FEATURES) as [PlanFeature, ...PlanFeature[]]);
/** Always part of Plus; listed for the app and the admin, never switchable. */
export const ALWAYS_PAID = ['doctor_calls'] as const;

export const planSettingsSchema = z
  .object({
    /** Monthly price for African countries (NGN) and everyone else (USD), like Family Care. */
    priceNgn: z.number().min(0).max(10_000_000).default(15_000),
    priceUsd: z.number().min(0).max(10_000).default(10),
    trialDays: z.number().int().min(0).max(90).default(7),
    periodDays: z.number().int().min(1).max(366).default(30),
    /** Calls included per period; null = no fixed limit. */
    callsPerPeriod: z.number().int().min(0).max(100).nullable().default(null),
    /** What the doctor earns for each included call, fixed when booked. */
    doctorEarningPerCallNgn: z.number().min(0).max(10_000_000).default(0),
    doctorEarningPerCallUsd: z.number().min(0).max(10_000).default(0),
    /** When calls can be booked, in the clinic's time zone. */
    callHours: z
      .object({
        timeZone: z.string().min(1).max(64).default('Africa/Lagos'),
        /** ISO weekdays, 1 = Monday … 7 = Sunday. */
        days: z.array(z.number().int().min(1).max(7)).min(1).max(7).default([1, 2, 3, 4, 5, 6]),
        startHour: hour.default(9),
        endHour: hour.default(17),
        slotMinutes: z.number().int().min(10).max(120).default(30),
      })
      .strict()
      .refine((h) => h.endHour > h.startHour, { message: 'endHour must be after startHour', path: ['endHour'] })
      .refine(
        (h) => {
          try {
            new Intl.DateTimeFormat('en-GB', { timeZone: h.timeZone });
            return true;
          } catch {
            return false;
          }
        },
        { message: 'Unknown time zone', path: ['timeZone'] },
      )
      .default({ timeZone: 'Africa/Lagos', days: [1, 2, 3, 4, 5, 6], startHour: 9, endHour: 17, slotMinutes: 30 }),
    /** Which switchable features need the plan. The default keeps today's rule: only the doctor is paid. */
    paidFeatures: z
      .array(planFeature)
      .max(Object.keys(PLAN_FEATURES).length)
      .transform((list) => [...new Set(list)])
      .default(['doctor_chat']),
  })
  .strict();
export type PlanSettings = z.infer<typeof planSettingsSchema>;
export const updatePlanSettingsSchema = planSettingsSchema;

/**
 * Applies a partial change on top of the saved settings. Parsing the body
 * alone would fill every missing field with its default and silently undo
 * earlier changes (e.g. saving the price reset the call hours).
 */
export async function mergePlanSettings(input: unknown): Promise<PlanSettings> {
  const current = await getPlanSettings();
  const body = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const hours = body.callHours && typeof body.callHours === 'object' ? body.callHours : {};
  return { ...current, ...body, callHours: { ...current.callHours, ...hours } } as PlanSettings;
}

export async function getPlanSettings(exec: Executor = db): Promise<PlanSettings> {
  const [row] = await exec.select().from(appSettings).where(eq(appSettings.key, MATERNAL_PLAN_KEY)).limit(1);
  const parsed = planSettingsSchema.safeParse(row?.value ?? {});
  return parsed.success ? parsed.data : planSettingsSchema.parse({});
}

export async function setPlanSettings(next: PlanSettings): Promise<PlanSettings> {
  await db.insert(appSettings).values({ key: MATERNAL_PLAN_KEY, value: next }).onDuplicateKeyUpdate({ set: { value: next } });
  return next;
}

// ─── Region and price ────────────────────────────────────────────────────────

export async function isAfrican(userId: string, exec: Executor = db) {
  const [user] = await exec.select({ country: users.country }).from(users).where(eq(users.id, userId));
  if (!user) throw notFound('User');
  return AFRICAN_COUNTRIES.has(user.country?.toUpperCase() ?? '');
}

export const planPrice = (plan: PlanSettings, african: boolean) =>
  african ? { amount: plan.priceNgn, currency: 'NGN' } : { amount: plan.priceUsd, currency: 'USD' };

export const callEarning = (plan: PlanSettings, african: boolean) =>
  african ? plan.doctorEarningPerCallNgn : plan.doctorEarningPerCallUsd;

// ─── Membership ──────────────────────────────────────────────────────────────

type SubRow = typeof maternalSubscriptions.$inferSelect;
const DAY = 86_400_000;
const addDays = (from: Date, days: number) => new Date(from.getTime() + days * DAY);

/** When her access ends (trial or paid period), or null if it never started. */
export function accessEndsAt(row: SubRow): Date | null {
  const ends = [row.trialEndsAt, row.currentPeriodEnd].filter((d): d is Date => d instanceof Date);
  return ends.length ? new Date(Math.max(...ends.map((d) => d.getTime()))) : null;
}

/** Can she talk to her doctor right now? A cancelled plan keeps access until it ends. */
export function isMember(row: SubRow | null | undefined, now = new Date()) {
  if (!row || row.status === 'expired') return false;
  const ends = accessEndsAt(row);
  return !!ends && ends > now;
}

/** What the app shows. `status` is the effective one: an ended plan reads 'expired'. */
export function serializeSubscription(row: SubRow | null, plan: PlanSettings, african: boolean, now = new Date()) {
  const member = isMember(row, now);
  return {
    subscription: row
      ? {
          id: row.id,
          status: member ? row.status : ('expired' as const),
          isMember: member,
          onTrial: member && row.status === 'trialing',
          trialEndsAt: row.trialEndsAt,
          currentPeriodEnd: row.currentPeriodEnd,
          accessEndsAt: accessEndsAt(row),
          cancelledAt: row.cancelledAt,
          callsUsed: row.callsUsedInPeriod,
          granted: row.grantedByAdminId !== null,
        }
      : null,
    plan: {
      price: planPrice(plan, african),
      trialDays: plan.trialDays,
      periodDays: plan.periodDays,
      callsPerPeriod: plan.callsPerPeriod,
      /** What needs the plan right now, calls always included. */
      paidFeatures: [...ALWAYS_PAID, ...plan.paidFeatures],
      /** One trial per mother, ever. */
      trialAvailable: !row && plan.trialDays > 0,
    },
  };
}

async function findSub(userId: string, exec: Executor = db, lock = false) {
  const q = exec.select().from(maternalSubscriptions).where(eq(maternalSubscriptions.userId, userId)).limit(1);
  const [row] = lock ? await q.for('update') : await q;
  return row ?? null;
}

export async function getSubscription(userId: string) {
  const [plan, african, row] = await Promise.all([getPlanSettings(), isAfrican(userId), findSub(userId)]);
  return serializeSubscription(row, plan, african);
}

export async function startTrial(userId: string) {
  const plan = await getPlanSettings();
  if (plan.trialDays <= 0) throw conflict('TRIAL_UNAVAILABLE', 'There is no free trial at the moment');
  const now = new Date();
  try {
    await db.insert(maternalSubscriptions).values({
      id: newId(),
      userId,
      status: 'trialing',
      trialStartedAt: now,
      trialEndsAt: addDays(now, plan.trialDays),
    });
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      throw conflict('TRIAL_UNAVAILABLE', 'Your free trial has already been used');
    }
    throw err;
  }
  return getSubscription(userId);
}

/** Stops renewal. Access continues until the trial or paid period ends. */
export async function cancelSubscription(userId: string) {
  const row = await findSub(userId);
  if (!isMember(row)) throw conflict('NOT_A_MEMBER', 'You have no active plan to cancel');
  await db
    .update(maternalSubscriptions)
    .set({ status: 'cancelled', cancelledAt: new Date() })
    .where(eq(maternalSubscriptions.id, row!.id));
  return getSubscription(userId);
}

/**
 * Called exclusively after a verified 'maternal_subscription' payment (and by an
 * admin grant). Paying while a paid period is running adds a period to its end;
 * otherwise a new period starts now with a fresh call allowance.
 */
export async function activateSubscription(tx: Tx, userId: string, opts: { grantedByAdminId?: string } = {}) {
  const plan = await getPlanSettings(tx);
  const row = await findSub(userId, tx, true);
  const now = new Date();
  const granted = opts.grantedByAdminId ? { grantedByAdminId: opts.grantedByAdminId } : {};
  if (!row) {
    const id = newId();
    await tx.insert(maternalSubscriptions).values({
      id,
      userId,
      status: 'active',
      currentPeriodStart: now,
      currentPeriodEnd: addDays(now, plan.periodDays),
      ...granted,
    });
    return id;
  }
  const running = row.currentPeriodEnd && row.currentPeriodEnd > now && (row.status === 'active' || row.status === 'cancelled');
  await tx
    .update(maternalSubscriptions)
    .set(
      running
        ? { status: 'active', cancelledAt: null, currentPeriodEnd: addDays(row.currentPeriodEnd!, plan.periodDays), ...granted }
        : {
            status: 'active',
            cancelledAt: null,
            // A trial that is still running is not lost: the paid period starts when it ends.
            currentPeriodStart: row.trialEndsAt && row.trialEndsAt > now ? row.trialEndsAt : now,
            currentPeriodEnd: addDays(row.trialEndsAt && row.trialEndsAt > now ? row.trialEndsAt : now, plan.periodDays),
            callsUsedInPeriod: 0,
            ...granted,
          },
    )
    .where(eq(maternalSubscriptions.id, row.id));
  return row.id;
}

/** For the checkout: what to charge and which row it is for (null before her first plan). */
export async function subscriptionCheckout(userId: string) {
  const [plan, african, row] = await Promise.all([getPlanSettings(), isAfrican(userId), findSub(userId)]);
  const price = planPrice(plan, african);
  if (price.amount <= 0) throw conflict('NOT_PAYABLE', 'Mama Cares Plus has no price set yet');
  return { purposeRefId: row?.id ?? null, ...price };
}

const membershipRequired = (what: string) => new AppError(403, 'MEMBERSHIP_REQUIRED', `${what} is part of Mama Cares Plus`);

/** Gate for calls: 403 MEMBERSHIP_REQUIRED, so the app shows the plan screen. */
export async function requireMember(userId: string, exec: Executor = db) {
  const row = await findSub(userId, exec);
  if (!isMember(row)) throw membershipRequired('Talking to your doctor');
  return row!;
}

/** Gate for a switchable feature: free unless the admin put it in the plan. */
export async function requireFeature(userId: string, feature: PlanFeature) {
  const plan = await getPlanSettings();
  if (!plan.paidFeatures.includes(feature)) return;
  const row = await findSub(userId);
  if (!isMember(row)) throw membershipRequired(PLAN_FEATURES[feature]);
}

/** The same gate as Express middleware, after `authenticate`. */
export const planFeatureGate = (feature: PlanFeature) => async (req: Request, _res: Response, next: NextFunction) => {
  await requireFeature(currentUser(req).userId, feature);
  next();
};

/**
 * Uses one included call (inside the booking transaction). Returns the
 * subscription id stored on the appointment so a cancellation can give it back.
 */
export async function useCall(tx: Tx, userId: string) {
  const plan = await getPlanSettings(tx);
  const row = await findSub(userId, tx, true);
  if (!isMember(row)) throw membershipRequired('A call with your doctor');
  if (plan.callsPerPeriod !== null && row!.callsUsedInPeriod >= plan.callsPerPeriod) {
    throw conflict('CALL_LIMIT_REACHED', `Your plan includes ${plan.callsPerPeriod} calls each period, and they have been used`);
  }
  await tx
    .update(maternalSubscriptions)
    .set({ callsUsedInPeriod: sql`${maternalSubscriptions.callsUsedInPeriod} + 1` })
    .where(eq(maternalSubscriptions.id, row!.id));
  return row!.id;
}

/** Gives a call back when she cancels in time. Never goes below zero. */
export async function returnCall(tx: Tx, subscriptionId: string) {
  await tx
    .update(maternalSubscriptions)
    .set({ callsUsedInPeriod: sql`${maternalSubscriptions.callsUsedInPeriod} - 1` })
    .where(and(eq(maternalSubscriptions.id, subscriptionId), gt(maternalSubscriptions.callsUsedInPeriod, 0)));
}
