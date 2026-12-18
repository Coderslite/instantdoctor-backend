import { and, count, eq, inArray, ne, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import {
  appointments,
  labResults,
  orderCheckouts,
  orderItems,
  orders,
  pharmacies,
  products,
  referrals,
  users,
} from '../../db/schema/index.js';
import { mailer } from '../../integrations/mailer.js';
import {
  convertCurrencyAmount,
  doctorEarningFx,
  type DoctorEarningFx,
} from '../../integrations/exchange-rates.js';
import { emailAppointmentUpdate } from '../appointments/appointment-emails.js';
import { sendPush, type PushMessage } from '../../integrations/push.js';
import { notFound } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { round2 } from '../../lib/money.js';
import { settleAppointment } from '../doctor-payouts/doctor-payouts.ledger.js';
import { realtime } from '../../realtime/gateway.js';
import { doctorPushTokens } from '../doctors/doctors.service.js';
import { activateFamilySubscription } from '../subscriptions/subscriptions.service.js';
import { activateSubscription as activateMaternalSubscription } from '../maternal/maternal.plan.js';
import { createNotification } from '../notifications/notifications.service.js';
import {
  doctorEarning,
  orderSurcharge,
  pharmacySplit,
  referralCommission,
  type FeePolicy,
} from '../pricing/fees.js';
import { formatNaira, recordOrderEvent } from '../pharmacy/marketplace.js';
import { creditReferralBalance, credit } from '../wallet/wallet.ledger.js';
import type { Effect } from './effects.js';

export interface FulfillmentResult {
  effects: Effect[];
  /** True when the target was already fulfilled (e.g. paid twice): needs a refund review. */
  duplicate: boolean;
}

export async function confirmFamilySubscription(
  tx: Tx,
  userId: string,
): Promise<FulfillmentResult> {
  await activateFamilySubscription(tx, userId);
  return {
    effects: [
      await createNotification(
        { userId, type: 'transaction', title: 'Your Family Care membership is active' },
        tx,
      ),
      await payerPush(tx, userId, {
        title: 'Payment confirmed',
        body: 'Your Family Care membership is active.',
        data: { type: 'transaction' },
      }),
    ],
    duplicate: false,
  };
}

/** Mama Cares Plus paid: start or extend her plan. Modeled on confirmFamilySubscription. */
export async function confirmMaternalSubscription(tx: Tx, userId: string): Promise<FulfillmentResult> {
  await activateMaternalSubscription(tx, userId);
  return {
    effects: [
      await createNotification({ userId, type: 'transaction', title: 'Your Mama Cares Plus plan is active' }, tx),
      await payerPush(tx, userId, {
        title: 'Payment confirmed',
        body: 'Your Mama Cares Plus plan is active.',
        data: { type: 'transaction' },
      }),
    ],
    duplicate: false,
  };
}

/**
 * A push to whoever paid, so they learn the payment went through even when
 * the app crashed or was closed during checkout.
 */
async function payerPush(tx: Tx, userId: string, message: PushMessage): Promise<Effect> {
  const [user] = await tx.select({ token: users.fcmToken }).from(users).where(eq(users.id, userId));
  return () => sendPush([user?.token], message);
}

const fmt = (d: Date) =>
  d.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC';

// ─── Appointments ────────────────────────────────────────────────────────────

/**
 * Marks an appointment as paid/confirmed and applies the booking side effects:
 * doctor earning, first-booking referral commission, user notification and
 * doctor alerts. Used for both paid bookings and free trials.
 */
export async function confirmAppointment(
  tx: Tx,
  appointmentId: string,
  opts: { currency?: string; feePolicy?: FeePolicy; doctorEarningFx?: DoctorEarningFx | null } = {},
): Promise<FulfillmentResult> {
  const [appointment] = await tx
    .select()
    .from(appointments)
    .where(eq(appointments.id, appointmentId))
    .for('update');
  if (!appointment) throw notFound('Appointment');
  if (appointment.isPaid && !appointment.isTrial) return { effects: [], duplicate: true };

  const now = new Date();
  // A checkout that settled after the booking was cancelled: keep the money on
  // record and hand it to admin review to refund, rather than reviving the booking.
  if (appointment.status === 'cancelled') {
    await tx
      .update(appointments)
      .set({
        isPaid: true,
        paidAt: now,
        currency: opts.currency ?? appointment.currency,
        status: 'pending',
        needsReviewAt: now,
        reviewReason: 'paid_after_cancel',
      })
      .where(eq(appointments.id, appointmentId));
    return {
      effects: [() => logger.warn({ appointmentId }, 'Payment settled on a cancelled appointment; flagged for review')],
      duplicate: false,
    };
  }

  const earning = appointment.isTrial
    ? 0
    : appointment.isSubscriptionCredit || appointment.hmoClaimId || appointment.maternalSubscriptionId
      ? // Fixed when booked: Family Care's GP rate, the HMO agreement's doctor pay,
        // or the Mama Cares Plus per-call rate (maternal_plan settings).
        appointment.doctorEarning
      : doctorEarning(appointment.price, opts.feePolicy);
  let earningFx = opts.doctorEarningFx ?? null;
  if (appointment.doctorId && appointment.currency && !earningFx) {
    const [doctor] = await tx
      .select({ currency: users.earningCurrency })
      .from(users)
      .where(eq(users.id, appointment.doctorId))
      .limit(1);
    if (!doctor) throw notFound('Doctor');
    earningFx = await doctorEarningFx(appointment.currency, doctor.currency);
  }
  await tx
    .update(appointments)
    .set({
      isPaid: true,
      paidAt: appointment.paidAt ?? now,
      currency: opts.currency ?? appointment.currency,
      doctorEarning: earning,
      ...(appointment.doctorId &&
        earningFx &&
        earning !== null && {
          doctorEarningConverted: convertCurrencyAmount(
            earning,
            earningFx.currency,
            earningFx.rate,
          ),
          doctorEarningCurrency: earningFx.currency,
          doctorEarningExchangeRate: earningFx.rate,
          doctorEarningConvertedAt: new Date(earningFx.capturedAt),
        }),
    })
    .where(eq(appointments.id, appointmentId));
  await tx.update(users).set({ hasPaid: true }).where(eq(users.id, appointment.userId));
  // Paid after the doctor already completed it (rare): credit their earning now.
  if (appointment.status === 'completed') await settleAppointment(tx, appointmentId);

  const effects: Effect[] = [];

  // Referral commission on the referred user's first paid booking.
  const [prior] = await tx
    .select({ n: count() })
    .from(appointments)
    .where(
      and(
        eq(appointments.userId, appointment.userId),
        eq(appointments.isPaid, true),
        ne(appointments.id, appointmentId),
      ),
    );
  if ((prior?.n ?? 0) === 0 && appointment.price > 0) {
    effects.push(
      ...(await awardReferralCommission(
        tx,
        appointment.userId,
        appointment.price,
        appointment.currency,
        opts.feePolicy,
      )),
    );
  }

  effects.push(
    await createNotification(
      {
        userId: appointment.userId,
        type: 'appointment',
        title: `You have successfully scheduled an appointment ${fmt(appointment.startTime)} - ${fmt(appointment.endTime)}`,
        uniqueId: appointment.id,
      },
      tx,
    ),
  );

  if (!appointment.isTrial && !appointment.isSubscriptionCredit && appointment.price > 0) {
    effects.push(
      await payerPush(tx, appointment.userId, {
        title: 'Payment confirmed',
        body: `Your consultation on ${fmt(appointment.startTime)} is booked.`,
        data: { id: appointment.id, type: 'appointment' },
      }),
    );
  }

  // Addressed bookings alert their doctor; open requests alert every doctor (first to accept wins).
  const tokens = await doctorPushTokens(tx, appointment.doctorId ?? undefined);
  effects.push(
    () =>
      sendPush(tokens, {
        title: 'New Appointment',
        body: 'A new appointment has been scheduled, kindly accept it.',
        data: { id: appointment.id, type: 'appointment' },
      }),
    () =>
      realtime.toUser(appointment.userId, 'appointment:updated', {
        id: appointment.id,
        status: appointment.status,
        isPaid: true,
      }),
    () => mailer.activity(appointment.userId, 'Appointment'),
    () => emailAppointmentUpdate(appointment.id, 'confirmed'),
  );

  return { effects, duplicate: false };
}

async function awardReferralCommission(
  tx: Tx,
  referredUserId: string,
  amount: number,
  currency: string | null,
  feePolicy?: FeePolicy,
): Promise<Effect[]> {
  const [referral] = await tx
    .select()
    .from(referrals)
    .where(and(eq(referrals.userId, referredUserId), eq(referrals.status, 'active')))
    .for('update');
  if (!referral?.referrerId) return [];
  // Commission is paid once per referred user. The row is locked, so this check is
  // race-free even if two of the user's bookings are paid concurrently.
  if (referral.lastCommissionAt) return [];

  const commission = referralCommission(amount, feePolicy);
  if (commission <= 0) return [];

  await tx
    .update(referrals)
    .set({
      totalCommissionEarned: sql`${referrals.totalCommissionEarned} + ${commission}`,
      lastCommissionAt: new Date(),
    })
    .where(eq(referrals.id, referral.id));
  await creditReferralBalance(tx, referral.referrerId, commission);

  const [referred] = await tx
    .select({ firstName: users.firstName })
    .from(users)
    .where(eq(users.id, referredUserId));
  const notify = await createNotification(
    {
      userId: referral.referrerId,
      type: 'transaction',
      title:
        `You earned ${currency ?? ''} ${commission.toFixed(2)} from ${referred?.firstName || 'a referred user'}'s appointment booking`.trim(),
    },
    tx,
  );
  return [notify];
}

// ─── Pharmacy orders ─────────────────────────────────────────────────────────

export async function confirmCheckout(
  tx: Tx,
  checkoutId: string,
  opts: { feePolicy?: FeePolicy; surcharge?: number } = {},
): Promise<FulfillmentResult> {
  const [checkout] = await tx
    .select()
    .from(orderCheckouts)
    .where(eq(orderCheckouts.id, checkoutId))
    .for('update');
  if (!checkout) throw notFound('Checkout');
  if (checkout.status === 'paid') return { effects: [], duplicate: true };

  await tx.update(orderCheckouts).set({ status: 'paid' }).where(eq(orderCheckouts.id, checkoutId));

  const checkoutOrders = await tx.select().from(orders).where(eq(orders.checkoutId, checkoutId));
  const items = checkoutOrders.length
    ? await tx
        .select()
        .from(orderItems)
        .where(
          inArray(
            orderItems.orderId,
            checkoutOrders.map((o) => o.id),
          ),
        )
    : [];

  for (const order of checkoutOrders) {
    const split = pharmacySplit(order.subtotal, order.deliveryFee, opts.feePolicy);
    await tx
      .update(orders)
      .set({
        status: 'pending',
        pharmacyEarning: split.pharmacyEarning,
        platformEarning: split.platformEarning,
      })
      .where(eq(orders.id, order.id));
    await recordOrderEvent(
      tx,
      order.id,
      'pending',
      'system',
      'Payment confirmed · sent to the pharmacy',
    );
  }
  for (const item of items) {
    if (!item.productId) continue;
    await tx
      .update(products)
      .set({ stockRemaining: sql`GREATEST(${products.stockRemaining} - ${item.quantity}, 0)` })
      .where(eq(products.id, item.productId));
  }

  const effects: Effect[] = [
    await createNotification(
      { userId: checkout.userId, type: 'transaction', title: 'Your purchase was successful' },
      tx,
    ),
    await payerPush(tx, checkout.userId, {
      title: 'Order placed',
      body:
        checkoutOrders.length > 1
          ? `Your order was sent to ${checkoutOrders.length} pharmacies. We’ll update you as each one accepts it.`
          : 'Your order was sent to the pharmacy. We’ll let you know as soon as they accept it.',
      data:
        checkoutOrders.length === 1
          ? { type: 'order', id: checkoutOrders[0]!.id }
          : { type: 'orders' },
    }),
    () => mailer.activity(checkout.userId, 'Order'),
  ];

  const [customer] = await tx
    .select({ firstName: users.firstName, lastName: users.lastName, email: users.email })
    .from(users)
    .where(eq(users.id, checkout.userId));
  const pharmacyRows = checkoutOrders.length
    ? await tx
        .select({ id: pharmacies.id, email: pharmacies.email, name: pharmacies.name })
        .from(pharmacies)
        .where(
          inArray(
            pharmacies.id,
            checkoutOrders.map((o) => o.pharmacyId),
          ),
        )
    : [];
  const pharmacyById = new Map(pharmacyRows.map((p) => [p.id, p]));
  const customerName =
    `${customer?.firstName ?? ''} ${customer?.lastName ?? ''}`.trim() || 'A customer';

  for (const order of checkoutOrders) {
    const pharmacy = pharmacyById.get(order.pharmacyId);
    if (!pharmacy?.email) continue;
    const lines = items
      .filter((i) => i.orderId === order.id)
      .map((i) => ({ name: i.name, quantity: i.quantity }));
    effects.push(() =>
      mailer.pharmacyNewOrder({
        to: pharmacy.email,
        pharmacyName: pharmacy.name,
        trackingId: order.trackingId,
        customerName,
        items: lines,
        deliveryAddress: order.address,
      }),
    );
  }

  // Itemised receipt for the customer.
  if (customer?.email) {
    const surcharge =
      opts.surcharge ?? orderSurcharge(round2(checkout.subtotal - checkout.hmoAmount), opts.feePolicy);
    effects.push(() =>
      mailer.orderReceipt({
        to: customer.email,
        firstName: customer.firstName,
        paidAt: new Date(),
        address: checkoutOrders[0]?.address ?? null,
        groups: checkoutOrders.map((order) => ({
          pharmacyName: pharmacyById.get(order.pharmacyId)?.name ?? 'Pharmacy',
          trackingId: order.trackingId,
          lines: items
            .filter((i) => i.orderId === order.id)
            .map((i) => ({
              name: i.name,
              quantity: i.quantity,
              amount: formatNaira(i.unitPrice * i.quantity),
            })),
          subtotal: formatNaira(order.subtotal),
          deliveryFee: formatNaira(order.deliveryFee),
        })),
        subtotal: formatNaira(checkout.subtotal),
        deliveryFee: formatNaira(checkout.deliveryFee),
        serviceCharge: formatNaira(surcharge),
        hmoCovered: checkout.hmoAmount > 0 ? formatNaira(checkout.hmoAmount) : null,
        total: formatNaira(checkout.totalAmount - checkout.hmoAmount + surcharge),
      }),
    );
  }

  return { effects, duplicate: false };
}

// ─── Lab results ─────────────────────────────────────────────────────────────

export async function confirmLabResult(tx: Tx, labResultId: string): Promise<FulfillmentResult> {
  const [result] = await tx
    .select()
    .from(labResults)
    .where(eq(labResults.id, labResultId))
    .for('update');
  if (!result) throw notFound('Lab result');
  if (result.status !== 'awaiting_payment') return { effects: [], duplicate: true };
  await tx.update(labResults).set({ status: 'pending' }).where(eq(labResults.id, labResultId));
  return {
    effects: [
      await createNotification(
        {
          userId: result.userId,
          type: 'lab_result',
          title: 'Payment received. A doctor will review your lab result shortly',
          uniqueId: labResultId,
        },
        tx,
      ),
      await payerPush(tx, result.userId, {
        title: 'Payment confirmed',
        body: 'A doctor will review your lab result shortly.',
        data: { id: labResultId, type: 'lab_result' },
      }),
      () => mailer.activity(result.userId, 'Lab Result'),
    ],
    duplicate: false,
  };
}

// ─── Wallet top-up ───────────────────────────────────────────────────────────

export async function confirmWalletTopUp(
  tx: Tx,
  payment: { id: string; userId: string; baseAmount: number; currency: string },
): Promise<FulfillmentResult> {
  const balance = await credit(tx, {
    userId: payment.userId,
    amount: payment.baseAmount,
    title: 'Wallet Top Up',
    paymentId: payment.id,
  });
  const [user] = await tx
    .select({ token: users.fcmToken })
    .from(users)
    .where(eq(users.id, payment.userId));
  const amountText = `${payment.currency} ${payment.baseAmount.toLocaleString('en-US')}`;
  return {
    duplicate: false,
    effects: [
      await createNotification(
        {
          userId: payment.userId,
          type: 'transaction',
          title: `Your top up of ${amountText} was successful`,
        },
        tx,
      ),
      () =>
        sendPush([user?.token], {
          title: 'Top-up Successful',
          body: `You have successfully topped up ${amountText}. New balance: ${payment.currency} ${balance.toLocaleString('en-US')}`,
          data: { type: 'transaction' },
        }),
    ],
  };
}
