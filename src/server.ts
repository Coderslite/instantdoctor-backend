import { createServer } from 'node:http';
import { env } from './config/env.js';
import { closeDatabase, databaseLabel } from './db/client.js';
import { createApp } from './app.js';
import { logger } from './lib/logger.js';
import { purgeExpiredIdempotencyKeys } from './middleware/idempotency.js';
import { purgeAbandonedUploads, purgeUnclaimedApplicantFiles } from './modules/files/files.service.js';
import { reconcilePendingPayments } from './modules/payments/payments.service.js';
import { sweepUnsettledOrders } from './modules/payouts/payouts.ledger.js';
import { reconcilePayouts, runWeeklyPayouts } from './modules/payouts/payouts.service.js';
import { sweepUnsettledAppointments } from './modules/doctor-payouts/doctor-payouts.ledger.js';
import {
  cancelUnpaidStartedAppointments,
  closeFinishedAppointments,
  remindDoctorsToComplete,
} from './modules/appointments/appointment-lifecycle.js';
import {
  reconcilePayouts as reconcileDoctorPayouts,
  runWeeklyPayouts as runWeeklyDoctorPayouts,
} from './modules/doctor-payouts/doctor-payouts.service.js';
import { closeRealtime, initRealtime } from './realtime/gateway.js';
import { assistantKillSwitchOn } from './modules/assistant/assistant.flags.js';
import { runOutreachPushes } from './modules/assistant/assistant.outreach.js';
import { reconcileOfferPurchases } from './modules/assistant/assistant.sales.js';
import { purgeExpiredTranscripts } from './modules/assistant/assistant.service.js';
import { purgeExpiredCommunityData } from './modules/community/community.jobs.js';
import { sendSessionReminders } from './modules/community/community.sessions.js';

const app = createApp();
const server = createServer(app);
initRealtime(server);

server.listen(env.PORT, () =>
  logger.info(
    { port: env.PORT, env: env.NODE_ENV, database: databaseLabel },
    'Instant Doctor API listening',
  ),
);

const housekeeping = setInterval(
  () => {
    purgeExpiredIdempotencyKeys()
      .then((n) => n > 0 && logger.info({ purged: n }, 'Expired idempotency keys purged'))
      .catch((err: unknown) => logger.error({ err }, 'Idempotency purge failed'));
    purgeAbandonedUploads()
      .then((n) => n > 0 && logger.info({ purged: n }, 'Abandoned uploads purged'))
      .catch((err: unknown) => logger.error({ err }, 'Upload purge failed'));
    purgeUnclaimedApplicantFiles()
      .then((n) => n > 0 && logger.info({ purged: n }, 'Unclaimed applicant documents purged'))
      .catch((err: unknown) => logger.error({ err }, 'Applicant document purge failed'));
  },
  60 * 60 * 1000,
);
housekeeping.unref();

// Settles payments whose webhook never arrived (see reconcilePendingPayments).
let reconciling = false;
const reconcilePayments = () => {
  if (reconciling) return;
  reconciling = true;
  reconcilePendingPayments()
    .then((s) => (s.succeeded > 0 || s.errors > 0) && logger.info(s, 'Pending payments reconciled'))
    .catch((err: unknown) => logger.error({ err }, 'Payment reconciliation failed'))
    .finally(() => (reconciling = false));
};
const paymentSweep = setInterval(reconcilePayments, 10 * 60 * 1000);
paymentSweep.unref();
setTimeout(reconcilePayments, 60 * 1000).unref();

// Pharmacy money: credit completed orders the ledger missed, settle transfers whose
// webhook never came, and start the weekly payout when its time comes.
let payoutsBusy = false;
const payoutJobs = () => {
  if (payoutsBusy) return;
  payoutsBusy = true;
  (async () => {
    const credited = await sweepUnsettledOrders();
    if (credited) logger.info({ credited }, 'Pharmacy earnings credited by sweep');
    const settled = await reconcilePayouts();
    if (settled) logger.info({ settled }, 'Pharmacy payouts reconciled');
    const run = await runWeeklyPayouts();
    if (run) logger.info(run, 'Weekly pharmacy payouts created');
    // Doctor money: the same three jobs for consultation earnings.
    const earned = await sweepUnsettledAppointments();
    if (earned) logger.info({ earned }, 'Doctor earnings credited by sweep');
    const doctorSettled = await reconcileDoctorPayouts();
    if (doctorSettled) logger.info({ settled: doctorSettled }, 'Doctor payouts reconciled');
    const doctorRun = await runWeeklyDoctorPayouts();
    if (doctorRun) logger.info(doctorRun, 'Weekly doctor payouts created');
  })()
    .catch((err: unknown) => logger.error({ err }, 'Payout jobs failed'))
    .finally(() => (payoutsBusy = false));
};
const payoutSweep = setInterval(payoutJobs, 5 * 60 * 1000);
payoutSweep.unref();
setTimeout(payoutJobs, 90 * 1000).unref();

// Consultations: remind doctors at the end time, then close finished ones (or send them to review).
let lifecycleBusy = false;
const lifecycleJobs = () => {
  if (lifecycleBusy) return;
  lifecycleBusy = true;
  (async () => {
    const lapsed = await cancelUnpaidStartedAppointments();
    if (lapsed) logger.info({ cancelled: lapsed }, 'Unpaid appointments cancelled at start time');
    const reminded = await remindDoctorsToComplete();
    if (reminded) logger.info({ reminded }, 'Doctors reminded to complete consultations');
    const closed = await closeFinishedAppointments();
    if (closed.completed || closed.flagged) logger.info(closed, 'Finished consultations closed');
  })()
    .catch((err: unknown) => logger.error({ err }, 'Consultation lifecycle jobs failed'))
    .finally(() => (lifecycleBusy = false));
};
const lifecycleSweep = setInterval(lifecycleJobs, 5 * 60 * 1000);
lifecycleSweep.unref();
setTimeout(lifecycleJobs, 2 * 60 * 1000).unref();

// The assistant: delete transcripts past their retention period, send any due outreach
// pushes (the flags and quiet hours are checked inside) and record verified offer purchases.
let assistantBusy = false;
const assistantJobs = () => {
  if (assistantBusy) return;
  assistantBusy = true;
  (async () => {
    const purged = await purgeExpiredTranscripts();
    if (purged) logger.info({ purged }, 'Expired assistant transcripts deleted');
    if (assistantKillSwitchOn()) return;
    await runOutreachPushes();
    const purchases = await reconcileOfferPurchases();
    if (purchases) logger.info({ purchases }, 'Assistant offer purchases recorded');
  })()
    .catch((err: unknown) => logger.error({ err }, 'Assistant jobs failed'))
    .finally(() => (assistantBusy = false));
};
const assistantSweep = setInterval(assistantJobs, 15 * 60 * 1000);
assistantSweep.unref();

// The community: remind members of a doctor session (its switches are checked inside), and
// delete what is past its retention period.
let communityBusy = false;
const communityJobs = () => {
  if (communityBusy) return;
  communityBusy = true;
  (async () => {
    const reminded = await sendSessionReminders();
    if (reminded) logger.info({ sessions: reminded }, 'Community session reminders sent');
    const purged = await purgeExpiredCommunityData();
    if (Object.values(purged).some((n) => Number(n) > 0)) logger.info(purged, 'Expired community data deleted');
  })()
    .catch((err: unknown) => logger.error({ err }, 'Community jobs failed'))
    .finally(() => (communityBusy = false));
};
const communitySweep = setInterval(communityJobs, 5 * 60 * 1000);
communitySweep.unref();

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Shutting down');
  clearInterval(housekeeping);
  clearInterval(paymentSweep);
  clearInterval(payoutSweep);
  clearInterval(lifecycleSweep);
  clearInterval(assistantSweep);
  clearInterval(communitySweep);
  const force = setTimeout(() => process.exit(1), 15_000);
  force.unref();
  server.close();
  await closeRealtime();
  await closeDatabase();
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (err) => logger.error({ err }, 'Unhandled promise rejection'));
