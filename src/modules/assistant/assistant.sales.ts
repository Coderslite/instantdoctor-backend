import { and, count, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { db } from '../../db/client.js';
import {
  assistantConversations,
  assistantHandoffs,
  assistantMessages,
  assistantSalesEvents,
  familySubscriptions,
  maternalSubscriptions,
  payments,
  type AssistantApp,
  type SalesEvent,
} from '../../db/schema/index.js';
import { notFound } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { listPackagesForUser } from '../appointments/appointments.service.js';
import { getPlanSettings, isAfrican, planPrice } from '../maternal/maternal.plan.js';
import { familySubscriptionPrice } from '../subscriptions/subscriptions.service.js';
import { hasMarketingConsent } from './assistant.consent.js';
import { getAssistantFlags } from './assistant.flags.js';
import { isProblemReport, SALES_FORBIDDEN } from './assistant.rules.js';

/**
 * Plan offers, within strict limits:
 *   - only for users who said yes to marketing (opt-in, withdrawable any time);
 *   - real prices read from the backend's own plans, never typed in here;
 *   - the copy pitches the product, never the person's health, and makes no
 *     health claims, urgency or discounts (checked against SALES_FORBIDDEN);
 *   - one offer at a time, at most once a week, always with "Not now";
 *   - never while the user has a problem open with support.
 * Buying uses the app's existing purchase screen and payment flow; a purchase
 * is recorded only when the backend has verified the payment.
 */

export const OFFER_INTERVAL_MS = 7 * 24 * 3_600_000;
/** After "Not now", that offer rests for a month. */
const DECLINE_REST_MS = 30 * 24 * 3_600_000;
/** A problem reported this recently means no offers. */
const SUPPORT_QUIET_MS = 2 * 3_600_000;
/** How long after "accepted" a verified payment counts as a purchase from the offer. */
const PURCHASE_WINDOW_MS = 14 * 24 * 3_600_000;

interface OfferCopy {
  key: string;
  app: AssistantApp;
  title: string;
  /** `{price}` is replaced with the real price. */
  body: string;
  cta: string;
  /** The app screen that runs the existing purchase flow. */
  route: string;
  /** payments.purpose a verified purchase of this offer has. */
  paymentPurpose: 'family_subscription' | 'appointment' | 'maternal_subscription';
}

/**
 * Sales copy. PENDING OWNER APPROVAL: the owner signs off every line before
 * the `sales` flag is turned on. Tests fail if any line uses a forbidden word.
 */
export const OFFER_COPY: OfferCopy[] = [
  {
    key: 'family_care',
    app: 'instant_doctor',
    title: 'Family Care',
    body: 'Family Care covers your household for {price} a month, with a GP consultation included each month.',
    cta: 'See Family Care',
    route: 'family_care',
    paymentPurpose: 'family_subscription',
  },
  {
    key: 'consultation',
    app: 'instant_doctor',
    title: 'Talk to a doctor from your phone',
    body: 'Video or chat consultations with licensed doctors start from {price}.',
    cta: 'See how booking works',
    route: 'consult',
    paymentPurpose: 'appointment',
  },
  {
    key: 'mama_cares_plus',
    app: 'mama_cares',
    title: 'Mama Cares Plus',
    body: 'Message and call your doctor in the app for {price} a month. Emergency help in the app is always free.',
    cta: 'See Mama Cares Plus',
    route: 'doctor',
    paymentPurpose: 'maternal_subscription',
  },
];

for (const copy of OFFER_COPY) {
  const text = `${copy.title} ${copy.body} ${copy.cta}`;
  if (SALES_FORBIDDEN.test(text)) throw new Error(`Sales copy "${copy.key}" uses a forbidden word`);
}

const formatPrice = (amount: number, currency: string) =>
  new Intl.NumberFormat('en-NG', { style: 'currency', currency, maximumFractionDigits: amount % 1 === 0 ? 0 : 2 }).format(amount);

/** The real price of an offer for this user, from the backend's own plans; null if it can't be offered. */
async function priceFor(key: string, userId: string): Promise<{ amount: number; currency: string } | null> {
  if (key === 'family_care') return familySubscriptionPrice(userId);
  if (key === 'consultation') {
    const packages = await listPackagesForUser(userId);
    const cheapest = packages
      .map((p) => p.price)
      .filter((p) => p.amount > 0)
      .sort((a, b) => a.amount - b.amount)[0];
    return cheapest ? { amount: cheapest.amount, currency: cheapest.currency } : null;
  }
  if (key === 'mama_cares_plus') return planPrice(await getPlanSettings(), await isAfrican(userId));
  return null;
}

async function alreadyHas(key: string, userId: string) {
  if (key === 'family_care') {
    const [row] = await db
      .select({ status: familySubscriptions.status })
      .from(familySubscriptions)
      .where(eq(familySubscriptions.userId, userId));
    return row?.status === 'active' || row?.status === 'trialing';
  }
  if (key === 'mama_cares_plus') {
    const [row] = await db
      .select({ status: maternalSubscriptions.status })
      .from(maternalSubscriptions)
      .where(eq(maternalSubscriptions.userId, userId));
    return row?.status === 'active' || row?.status === 'trialing';
  }
  return false;
}

/** Pure rule for the launch-gate cases: may an offer be shown now? */
export function mayShowOffer(input: {
  flagOn: boolean;
  marketingConsent: boolean;
  lastOfferAt: Date | null;
  inSupportIssue: boolean;
  now: Date;
}) {
  if (!input.flagOn || !input.marketingConsent || input.inSupportIssue) return false;
  return !input.lastOfferAt || input.now.getTime() - input.lastOfferAt.getTime() >= OFFER_INTERVAL_MS;
}

/** An open handoff, or a problem reported in the last two hours. */
export async function inSupportIssue(userId: string, now = new Date()) {
  const [open] = await db
    .select({ n: count() })
    .from(assistantHandoffs)
    .where(and(eq(assistantHandoffs.userId, userId), inArray(assistantHandoffs.status, ['open', 'assigned'])));
  if ((open?.n ?? 0) > 0) return true;
  const recent = await db
    .select({ body: assistantMessages.body })
    .from(assistantMessages)
    .innerJoin(assistantConversations, eq(assistantConversations.id, assistantMessages.conversationId))
    .where(
      and(
        eq(assistantConversations.userId, userId),
        eq(assistantMessages.role, 'user'),
        gte(assistantMessages.createdAt, new Date(now.getTime() - SUPPORT_QUIET_MS)),
      ),
    );
  return recent.some((m) => isProblemReport(m.body));
}

async function lastShownAt(userId: string) {
  const [row] = await db
    .select({ at: assistantSalesEvents.createdAt })
    .from(assistantSalesEvents)
    .where(and(eq(assistantSalesEvents.userId, userId), eq(assistantSalesEvents.event, 'shown')))
    .orderBy(desc(assistantSalesEvents.createdAt))
    .limit(1);
  return row?.at ?? null;
}

async function recentlyDeclined(userId: string, now: Date) {
  const rows = await db
    .select({ key: assistantSalesEvents.offerKey })
    .from(assistantSalesEvents)
    .where(
      and(
        eq(assistantSalesEvents.userId, userId),
        eq(assistantSalesEvents.event, 'declined'),
        gte(assistantSalesEvents.createdAt, new Date(now.getTime() - DECLINE_REST_MS)),
      ),
    );
  return new Set(rows.map((r) => r.key));
}

async function recordEvent(userId: string | null, app: AssistantApp, key: string, event: SalesEvent, price?: { amount: number; currency: string } | null, paymentReference?: string) {
  await db.insert(assistantSalesEvents).values({
    id: newId(),
    userId,
    app,
    offerKey: key,
    event,
    amount: price?.amount ?? null,
    currency: price?.currency ?? null,
    paymentReference: paymentReference ?? null,
  });
}

export interface Offer {
  key: string;
  title: string;
  body: string;
  price: { amount: number; currency: string };
  cta: { label: string; route: string };
  /** Always offered alongside the CTA. */
  dismissLabel: 'Not now';
}

/**
 * The one offer to show now, or null. Showing it is recorded, which starts
 * the one-week wait before any other offer.
 */
export async function currentOffer(userId: string, app: AssistantApp, now = new Date()): Promise<Offer | null> {
  const flags = await getAssistantFlags();
  const allowed = mayShowOffer({
    flagOn: flags.sales && (app === 'mama_cares' ? flags.mama_cares_assistant : flags.assistant),
    marketingConsent: await hasMarketingConsent(userId),
    lastOfferAt: await lastShownAt(userId),
    inSupportIssue: await inSupportIssue(userId, now),
    now,
  });
  if (!allowed) return null;
  const declined = await recentlyDeclined(userId, now);
  for (const copy of OFFER_COPY.filter((c) => c.app === app)) {
    if (declined.has(copy.key) || (await alreadyHas(copy.key, userId))) continue;
    const price = await priceFor(copy.key, userId);
    if (!price) continue;
    await recordEvent(userId, app, copy.key, 'shown', price);
    return offerFrom(copy, price);
  }
  return null;
}

const offerFrom = (copy: OfferCopy, price: { amount: number; currency: string }): Offer => ({
  key: copy.key,
  title: copy.title,
  body: copy.body.replace('{price}', formatPrice(price.amount, price.currency)),
  price,
  cta: { label: copy.cta, route: copy.route },
  dismissLabel: 'Not now',
});

export const offerKeysFor = (app: AssistantApp) => OFFER_COPY.filter((c) => c.app === app).map((c) => c.key);

/**
 * Test tool: why this offer would not be shown to this user right now, in
 * plain words (empty: it would be, the next time they ask about plans).
 */
export async function offerBlockers(userId: string, app: AssistantApp, key: string, now = new Date()) {
  const flags = await getAssistantFlags();
  const reasons: string[] = [];
  if (!flags.sales) reasons.push('The Sales switch is off.');
  if (!(await hasMarketingConsent(userId))) reasons.push('They have not turned on offers (marketing consent).');
  const last = await lastShownAt(userId);
  if (last && now.getTime() - last.getTime() < OFFER_INTERVAL_MS) reasons.push('They were shown an offer in the last 7 days.');
  if (await inSupportIssue(userId, now)) reasons.push('They have an open support problem.');
  if ((await recentlyDeclined(userId, now)).has(key)) reasons.push('They said "Not now" to this offer in the last 30 days.');
  if (await alreadyHas(key, userId)) reasons.push('They already have this plan.');
  return reasons;
}

/**
 * Test tool: the offer with its real price, ignoring the rules above. Recorded
 * as shown (so its button works as in real use). Null when there is no price
 * to offer (for example, no plan is set up).
 */
export async function testOffer(userId: string, app: AssistantApp, key?: string): Promise<{ offer: Offer; normallyBlockedBy: string[] } | null> {
  for (const copy of OFFER_COPY.filter((c) => c.app === app && (!key || c.key === key))) {
    const price = await priceFor(copy.key, userId);
    if (!price) continue;
    // Before recording it, or this test offer would count against itself.
    const normallyBlockedBy = await offerBlockers(userId, app, copy.key);
    await recordEvent(userId, app, copy.key, 'shown', price);
    return { offer: offerFrom(copy, price), normallyBlockedBy };
  }
  return null;
}

/** The user tapped the offer's button or "Not now". */
export async function respondToOffer(userId: string, app: AssistantApp, key: string, event: 'accepted' | 'declined') {
  const copy = OFFER_COPY.find((c) => c.key === key && c.app === app);
  if (!copy) throw notFound('Offer');
  const [shown] = await db
    .select({ id: assistantSalesEvents.id })
    .from(assistantSalesEvents)
    .where(and(eq(assistantSalesEvents.userId, userId), eq(assistantSalesEvents.offerKey, key), eq(assistantSalesEvents.event, 'shown')))
    .limit(1);
  if (!shown) throw notFound('Offer');
  await recordEvent(userId, app, key, event);
  return { recorded: event, route: event === 'accepted' ? copy.route : null };
}

/**
 * Records purchases that followed an accepted offer, using only payments the
 * backend itself verified (status succeeded). Reads payments; never writes them.
 */
export async function reconcileOfferPurchases(now = new Date()) {
  const accepted = await db
    .select()
    .from(assistantSalesEvents)
    .where(
      and(
        eq(assistantSalesEvents.event, 'accepted'),
        gte(assistantSalesEvents.createdAt, new Date(now.getTime() - PURCHASE_WINDOW_MS)),
      ),
    );
  let recorded = 0;
  for (const a of accepted) {
    if (!a.userId) continue;
    const copy = OFFER_COPY.find((c) => c.key === a.offerKey);
    if (!copy) continue;
    // Compared in code, not joined: the new tables' text collation may differ from payments'.
    const candidates = await db
      .select({ reference: payments.reference, amount: payments.amount, currency: payments.currency })
      .from(payments)
      .where(
        and(
          eq(payments.userId, a.userId),
          eq(payments.purpose, copy.paymentPurpose),
          eq(payments.status, 'succeeded'),
          gte(payments.paidAt, a.createdAt),
        ),
      )
      .orderBy(payments.paidAt)
      .limit(20);
    const counted = candidates.length
      ? new Set(
          (
            await db
              .select({ ref: assistantSalesEvents.paymentReference })
              .from(assistantSalesEvents)
              .where(inArray(assistantSalesEvents.paymentReference, candidates.map((c) => c.reference)))
          ).map((r) => r.ref),
        )
      : new Set<string | null>();
    const paid = candidates.find((c) => !counted.has(c.reference));
    if (!paid) continue;
    await recordEvent(a.userId, a.app, a.offerKey, 'purchased', { amount: paid.amount, currency: paid.currency }, paid.reference);
    recorded++;
  }
  return recorded;
}

/** For the admin dashboard: offer events by app, offer and event. */
export async function salesTotals(since: Date) {
  return db
    .select({
      app: assistantSalesEvents.app,
      offerKey: assistantSalesEvents.offerKey,
      event: assistantSalesEvents.event,
      n: count(),
    })
    .from(assistantSalesEvents)
    .where(sql`${assistantSalesEvents.createdAt} >= ${since}`)
    .groupBy(assistantSalesEvents.app, assistantSalesEvents.offerKey, assistantSalesEvents.event);
}
