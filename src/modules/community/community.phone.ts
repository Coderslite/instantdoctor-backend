import { randomInt } from 'node:crypto';
import { and, eq, gt, lt, sql } from 'drizzle-orm';
import { env } from '../../config/env.js';
import { databaseConfig, db } from '../../db/client.js';
import { communityPhoneVerifications, users } from '../../db/schema/index.js';
import { safeEqual, sha256 } from '../../lib/crypto.js';
import { affectedRows, isDuplicateKeyError } from '../../lib/db-errors.js';
import { AppError, badRequest, conflict, serviceUnavailable } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { toE164 } from '../../lib/phone.js';
import { COMMUNITY_CONFIG } from './community.config.js';

/**
 * Confirms a phone number with a texted code. The backend had no SMS service
 * before this, so sending sits behind one interface. users.phone_number is
 * never read as proof and never written.
 */
export interface SmsSender {
  send(to: string, text: string): Promise<void>;
}

/** Writes the code to the server log instead of texting it. Local testing only. */
const logSender: SmsSender = {
  async send(to, text) {
    logger.info({ to: `…${to.slice(-4)}`, text }, 'Community SMS (log only, not sent)');
  },
};

let override: SmsSender | null | undefined;
/** Tests only. Pass undefined to restore. */
export function setSmsSenderForTests(sender: SmsSender | null | undefined) {
  override = sender;
}

/** Null until an SMS provider is chosen and added here: then nobody can verify, so nobody can post. */
export function smsSender(): SmsSender | null {
  if (override !== undefined) return override;
  if (env.COMMUNITY_SMS_PROVIDER === 'log' && databaseConfig.target !== 'live') return logSender;
  return null;
}

let requiredOverride: boolean | undefined;
/** Tests only. Pass undefined to restore. */
export function setPhoneRequiredForTests(required: boolean | undefined) {
  requiredOverride = required;
}

/** Whether posting needs a confirmed phone. Can only be switched off away from the live database. */
export function phoneRequired(target = databaseConfig.target): boolean {
  if (target === 'live') return true;
  return requiredOverride ?? env.COMMUNITY_PHONE_CHECK === 'on';
}

const DAY = 86_400_000;
const C = COMMUNITY_CONFIG.phone;
const codeHashOf = (userId: string, code: string) => sha256(`${userId}:${code}`);

export async function startPhoneCheck(userId: string, raw: string) {
  const sender = smsSender();
  if (!sender) throw serviceUnavailable('Phone checks are not available yet. Please try again later.');
  const [user] = await db.select({ country: users.country }).from(users).where(eq(users.id, userId));
  const phone = toE164(raw, user?.country ?? 'NG') ?? toE164(raw, 'NG');
  if (!phone) throw badRequest('Please enter a valid phone number');
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx.insert(communityPhoneVerifications).values({ userId }).onDuplicateKeyUpdate({ set: { userId } });
    const [row] = await tx.select().from(communityPhoneVerifications).where(eq(communityPhoneVerifications.userId, userId)).for('update');
    const last = row!.lastSentAt?.getTime() ?? 0;
    if (now.getTime() - last < C.resendSeconds * 1000) throw conflict('OTP_RATE_LIMITED', 'Please wait a minute before asking for another code');
    const sentToday = now.getTime() - last > DAY ? 0 : row!.sentToday;
    if (sentToday >= C.maxSendsPerDay) throw new AppError(429, 'DAILY_LIMIT', 'Too many codes today. Please try again tomorrow.');
    await tx
      .update(communityPhoneVerifications)
      .set({
        pendingPhone: phone,
        codeHash: codeHashOf(userId, code),
        codeExpiresAt: new Date(now.getTime() + C.codeMinutes * 60_000),
        attempts: 0,
        lastSentAt: now,
        sentToday: sentToday + 1,
      })
      .where(eq(communityPhoneVerifications.userId, userId));
  });
  try {
    await sender.send(phone, `${code} is your Mama Cares community code. It works for ${C.codeMinutes} minutes.`);
  } catch (err) {
    logger.error({ err }, 'Community SMS failed');
    throw serviceUnavailable("We couldn't send the code. Please try again shortly.");
  }
  return { sentTo: phone.slice(-4), expiresInMinutes: C.codeMinutes };
}

export async function confirmPhone(userId: string, code: string) {
  const wrong = () => new AppError(422, 'WRONG_CODE', 'That code is wrong or has expired');
  // Counts the try first, in one statement, so guesses sent at once can't exceed the limit.
  const counted = await db
    .update(communityPhoneVerifications)
    .set({ attempts: sql`${communityPhoneVerifications.attempts} + 1` })
    .where(
      and(
        eq(communityPhoneVerifications.userId, userId),
        lt(communityPhoneVerifications.attempts, C.maxAttempts),
        gt(communityPhoneVerifications.codeExpiresAt, new Date()),
      ),
    );
  if (affectedRows(counted) === 0) throw wrong();
  const [row] = await db.select().from(communityPhoneVerifications).where(eq(communityPhoneVerifications.userId, userId));
  if (!row?.codeHash || !row.pendingPhone || !safeEqual(row.codeHash, codeHashOf(userId, code))) throw wrong();
  try {
    await db
      .update(communityPhoneVerifications)
      .set({ verifiedPhone: row.pendingPhone, verifiedAt: new Date(), pendingPhone: null, codeHash: null, codeExpiresAt: null })
      .where(eq(communityPhoneVerifications.userId, userId));
  } catch (err) {
    if (isDuplicateKeyError(err)) throw conflict('PHONE_IN_USE', 'This number is already used by another community account');
    throw err;
  }
  return { phoneVerified: true, phoneEnding: row.pendingPhone.slice(-4) };
}
