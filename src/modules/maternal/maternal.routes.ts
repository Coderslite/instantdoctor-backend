import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { isTest } from '../../config/env.js';
import { parse } from '../../lib/validation.js';
import { authenticateAdmin, currentAdmin } from '../../middleware/authenticate-admin.js';
import { authenticate, currentUser, requireRole } from '../../middleware/authenticate.js';
import { idempotent } from '../../middleware/idempotency.js';
import {
  ANTENATAL_SCHEDULE_WEEKS,
  CLINICAL_SIGN_OFF,
  MATERNAL_THRESHOLDS,
  POSTPARTUM_CHECKS,
  PREGNANCY_LENGTH_DAYS,
} from './maternal.clinical-config.js';
import {
  getMaternalFlags,
  maternalKillSwitchOn,
  requireMaternalFlag,
  setMaternalFlags,
  updateMaternalFlagsSchema,
} from './maternal.flags.js';
import { assignmentSettingsSchema, getAssignmentSettings, setAssignmentSettings } from './maternal.assignment.js';
import * as care from './maternal.care.js';
import * as memories from './maternal.memories.js';
import * as plan from './maternal.plan.js';
import * as schemas from './maternal.schemas.js';
import * as service from './maternal.service.js';

/**
 * BumpCare (maternal care), mounted at /maternal. A new prefix: no Instant
 * Doctor route is changed. Everything is off unless MATERNAL_ENABLED=true and
 * the matching runtime flag is on (see maternal.flags.ts).
 */
export const maternalRouter = Router();

const waitlistLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false, skip: () => isTest });

const patient = [requireMaternalFlag('app'), authenticate, requireRole('user')];
const doctor = [requireMaternalFlag('app'), authenticate, requireRole('doctor')];

/** Public: what is switched on, plus the clinical values the app uses. Always answers, even when everything is off. */
maternalRouter.get('/config', async (_req, res) => {
  const flags = await getMaternalFlags();
  res.set('Cache-Control', 'public, max-age=60');
  res.json({
    enabled: flags.app,
    landing: flags.landing,
    waitlist: flags.waitlist,
    memories: flags.app && flags.memories,
    clinical: {
      signOff: CLINICAL_SIGN_OFF,
      thresholds: MATERNAL_THRESHOLDS,
      pregnancyLengthDays: PREGNANCY_LENGTH_DAYS,
      antenatalScheduleWeeks: ANTENATAL_SCHEDULE_WEEKS,
      postpartumChecks: POSTPARTUM_CHECKS,
    },
    killSwitch: maternalKillSwitchOn(),
  });
});

maternalRouter.post('/waitlist', requireMaternalFlag('waitlist'), waitlistLimiter, async (req, res) => {
  const { created } = await service.joinWaitlist(parse(schemas.waitlistSchema, req.body));
  res.status(created ? 201 : 200).json({ joined: true });
});

maternalRouter.get('/content', requireMaternalFlag('app'), async (req, res) => {
  res.json(await service.listPublishedContent(parse(schemas.contentQuery, req.query)));
});

// ─── Patient (role user) ───────────────────────────────────────────────────

maternalRouter.get('/pregnancy', ...patient, async (req, res) => {
  res.json(await service.getPregnancy(currentUser(req).userId));
});

maternalRouter.put('/pregnancy', ...patient, async (req, res) => {
  const { created, ...body } = await service.upsertPregnancy(currentUser(req).userId, parse(schemas.pregnancySchema, req.body));
  res.status(created ? 201 : 200).json(body);
});

maternalRouter.post('/pregnancy/delivery', ...patient, async (req, res) => {
  res.json(await service.recordDelivery(currentUser(req).userId, parse(schemas.deliverySchema, req.body)));
});

maternalRouter.get('/visits', ...patient, async (req, res) => {
  res.json(await service.listVisits(currentUser(req).userId));
});

maternalRouter.patch('/visits/:id', ...patient, async (req, res) => {
  res.json(await service.updateVisit(currentUser(req).userId, String(req.params.id), parse(schemas.updateVisitSchema, req.body)));
});

maternalRouter.get('/vitals', ...patient, async (req, res) => {
  const { limit } = parse(schemas.vitalsQuery, req.query);
  res.json(await service.listVitals(currentUser(req).userId, limit));
});

maternalRouter.post('/vitals', ...patient, async (req, res) => {
  res.status(201).json(await service.addVital(currentUser(req).userId, parse(schemas.vitalSchema, req.body)));
});

maternalRouter.get('/alerts', ...patient, async (req, res) => {
  res.json(await service.listOwnAlerts(currentUser(req).userId));
});

maternalRouter.post('/alerts', ...patient, async (req, res) => {
  res.status(201).json(await service.reportRedFlags(currentUser(req).userId, parse(schemas.redFlagSchema, req.body)));
});

maternalRouter.get('/packages', ...patient, async (req, res) => {
  res.json({ items: await service.listMaternalPackages(currentUser(req).userId) });
});

// ─── BumpCare Plus and talking to her doctor (0043) ──────────────────────

maternalRouter.get('/subscription', ...patient, async (req, res) => {
  res.json(await plan.getSubscription(currentUser(req).userId));
});
maternalRouter.post('/subscription/trial', ...patient, async (req, res) => {
  res.status(201).json(await plan.startTrial(currentUser(req).userId));
});
/** Stops renewal; access continues to the end of the trial or paid period. Pay with POST /payments { purpose: "maternal_subscription" }. */
maternalRouter.post('/subscription/cancel', ...patient, async (req, res) => {
  res.json(await plan.cancelSubscription(currentUser(req).userId));
});

maternalRouter.get('/messages', ...patient, async (req, res) => {
  res.json(await care.listOwnMessages(currentUser(req).userId, parse(schemas.messagesQuery, req.query)));
});
maternalRouter.post('/messages', ...patient, async (req, res) => {
  res.status(201).json(await care.sendOwnMessage(currentUser(req).userId, parse(schemas.messageSchema, req.body)));
});
maternalRouter.post('/messages/read', ...patient, async (req, res) => {
  await care.markOwnMessagesRead(currentUser(req).userId);
  res.status(204).end();
});

maternalRouter.get('/slots', ...patient, async (req, res) => {
  res.json(await care.listSlots(currentUser(req).userId, parse(schemas.slotsQuery, req.query).date));
});
maternalRouter.get('/appointments', ...patient, async (req, res) => {
  res.json(await care.listCalls(currentUser(req).userId));
});
/** A call with her assigned doctor, included in BumpCare Plus (no payment). Idempotency-Key as POST /appointments. */
maternalRouter.post('/appointments', ...patient, idempotent('maternal.appointments.create'), async (req, res) => {
  const { call, created } = await care.bookCall(
    currentUser(req).userId,
    parse(schemas.memberBookingSchema, req.body),
    req.idempotencyKey,
    req.get('x-timezone'),
  );
  res.status(created ? 201 : 200).json(call);
});
maternalRouter.patch('/appointments/:id', ...patient, async (req, res) => {
  res.json(await care.rescheduleCall(currentUser(req).userId, String(req.params.id), parse(schemas.rescheduleSchema, req.body)));
});
maternalRouter.post('/appointments/:id/cancel', ...patient, async (req, res) => {
  res.json(await care.cancelCall(currentUser(req).userId, String(req.params.id)));
});

maternalRouter.get('/symptoms', ...patient, async (req, res) => {
  res.json(await care.listSymptoms(currentUser(req).userId, parse(schemas.symptomsQuery, req.query).limit));
});
maternalRouter.post('/symptoms', ...patient, async (req, res) => {
  res.status(201).json(await care.addSymptom(currentUser(req).userId, parse(schemas.symptomSchema, req.body)));
});
maternalRouter.get('/doses', ...patient, async (req, res) => {
  res.json(await care.listDoses(currentUser(req).userId, parse(schemas.dosesQuery, req.query)));
});
maternalRouter.post('/doses', ...patient, async (req, res) => {
  res.status(201).json(await care.logDose(currentUser(req).userId, parse(schemas.doseLogSchema, req.body)));
});
maternalRouter.delete('/doses/:id', ...patient, async (req, res) => {
  await care.deleteDose(currentUser(req).userId, String(req.params.id));
  res.status(204).end();
});
const memoryRoutes = [...patient, requireMaternalFlag('memories')];
maternalRouter.get('/memories', ...memoryRoutes, async (req, res) => {
  res.json(await memories.listMemories(currentUser(req).userId, parse(schemas.memoriesQuery, req.query)));
});
maternalRouter.post('/memories', ...memoryRoutes, plan.planFeatureGate('memories'), async (req, res) => {
  res.status(201).json(await memories.createMemory(currentUser(req).userId, parse(schemas.memorySchema, req.body)));
});
maternalRouter.get('/memories/:id', ...memoryRoutes, async (req, res) => {
  res.json(await memories.getMemory(currentUser(req).userId, String(req.params.id)));
});
maternalRouter.patch('/memories/:id', ...memoryRoutes, plan.planFeatureGate('memories'), async (req, res) => {
  res.json(await memories.updateMemory(currentUser(req).userId, String(req.params.id), parse(schemas.memoryUpdateSchema, req.body)));
});
maternalRouter.delete('/memories/:id', ...memoryRoutes, async (req, res) => {
  await memories.deleteMemory(currentUser(req).userId, String(req.params.id));
  res.status(204).end();
});
maternalRouter.get('/birth-prep', ...patient, async (req, res) => {
  res.json(await care.getBirthPrep(currentUser(req).userId));
});
maternalRouter.put('/birth-prep', ...patient, plan.planFeatureGate('birth_prep'), async (req, res) => {
  res.json(await care.updateBirthPrep(currentUser(req).userId, parse(schemas.birthPrepSchema, req.body)));
});

// ─── Doctor (role doctor) ──────────────────────────────────────────────────

maternalRouter.get('/doctor/patients', ...doctor, async (req, res) => {
  res.json(await service.listDoctorPatients(currentUser(req).userId));
});

/** One of her mothers in full (`:id` is the pregnancy id). */
maternalRouter.get('/doctor/patients/:id', ...doctor, async (req, res) => {
  res.json(await service.getDoctorPatient(currentUser(req).userId, String(req.params.id)));
});

maternalRouter.put('/doctor/patients/:id/high-risk', ...doctor, async (req, res) => {
  res.json(await service.setHighRisk(currentUser(req).userId, String(req.params.id), parse(schemas.highRiskSchema, req.body)));
});

/** Her doctor's side of the standing chat (`:id` is the pregnancy id). */
maternalRouter.get('/doctor/patients/:id/messages', ...doctor, async (req, res) => {
  res.json(await care.doctorListMessages(currentUser(req).userId, String(req.params.id), parse(schemas.messagesQuery, req.query)));
});
maternalRouter.post('/doctor/patients/:id/messages', ...doctor, async (req, res) => {
  res.status(201).json(await care.doctorReply(currentUser(req).userId, String(req.params.id), parse(schemas.replySchema, req.body)));
});

/** Admin Maternal section, mounted at /admin/maternal (before /admin). Uses the existing admin auth and area rules. */
export const adminMaternalRouter = Router();
adminMaternalRouter.use(requireMaternalFlag(), authenticateAdmin);

// The switches stay reachable while the section itself is off, so it can be turned on.
adminMaternalRouter.get('/flags', async (_req, res) => res.json(await getMaternalFlags()));
adminMaternalRouter.put('/flags', async (req, res) => res.json(await setMaternalFlags(parse(updateMaternalFlagsSchema, req.body))));

adminMaternalRouter.use(requireMaternalFlag('admin'));

adminMaternalRouter.get('/assignment', async (_req, res) => res.json(await getAssignmentSettings()));
adminMaternalRouter.put('/assignment', async (req, res) =>
  res.json(await setAssignmentSettings(parse(assignmentSettingsSchema, req.body))),
);

adminMaternalRouter.get('/patients', async (req, res) => res.json(await service.adminListPatients(parse(schemas.adminPatientsQuery, req.query))));
adminMaternalRouter.get('/patients/:id', async (req, res) => res.json(await service.adminGetPatient(String(req.params.id))));
adminMaternalRouter.patch('/patients/:id', async (req, res) =>
  res.json(await service.adminAssignDoctor(String(req.params.id), parse(schemas.assignDoctorSchema, req.body))),
);
adminMaternalRouter.get('/alerts', async (req, res) => res.json(await service.adminListAlerts(parse(schemas.adminAlertsQuery, req.query))));
adminMaternalRouter.post('/alerts/:id/acknowledge', async (req, res) =>
  res.json(await service.adminAcknowledgeAlert(currentAdmin(req).adminId, String(req.params.id), parse(schemas.alertNoteSchema, req.body ?? {}).note)),
);
adminMaternalRouter.post('/alerts/:id/escalate', async (req, res) =>
  res.json(await service.adminEscalateAlert(currentAdmin(req).adminId, String(req.params.id), parse(schemas.escalateSchema, req.body))),
);
adminMaternalRouter.post('/alerts/:id/resolve', async (req, res) =>
  res.json(await service.adminResolveAlert(String(req.params.id), parse(schemas.alertNoteSchema, req.body ?? {}).note)),
);
adminMaternalRouter.get('/packages', async (_req, res) => res.json(await service.adminListPackages()));
adminMaternalRouter.post('/packages', async (req, res) => res.status(201).json(await service.adminCreatePackage(parse(schemas.maternalPackageSchema, req.body))));
adminMaternalRouter.patch('/packages/:id', async (req, res) =>
  res.json(await service.adminUpdatePackage(String(req.params.id), parse(schemas.updateMaternalPackageSchema, req.body))),
);
adminMaternalRouter.get('/appointments', async (req, res) => res.json(await service.adminListAppointments(parse(schemas.adminListQuery, req.query))));
adminMaternalRouter.get('/content', async (_req, res) => res.json(await service.adminListContent()));
adminMaternalRouter.post('/content', async (req, res) => res.status(201).json(await service.adminCreateContent(parse(schemas.contentSchema, req.body))));
adminMaternalRouter.patch('/content/:id', async (req, res) =>
  res.json(await service.adminUpdateContent(String(req.params.id), parse(schemas.updateContentSchema, req.body))),
);
adminMaternalRouter.delete('/content/:id', async (req, res) => {
  await service.adminDeleteContent(String(req.params.id));
  res.status(204).end();
});
adminMaternalRouter.get('/plan', async (_req, res) => res.json(await plan.getPlanSettings()));
adminMaternalRouter.put('/plan', async (req, res) =>
  res.json(await plan.setPlanSettings(parse(plan.updatePlanSettingsSchema, await plan.mergePlanSettings(req.body)))),
);
adminMaternalRouter.get('/subscriptions', async (req, res) =>
  res.json(await care.adminListSubscriptions(parse(schemas.adminSubscriptionsQuery, req.query))),
);
adminMaternalRouter.post('/subscriptions/grant', async (req, res) =>
  res.json(await care.adminGrantSubscription(currentAdmin(req).adminId, parse(schemas.grantSchema, req.body).userId)),
);
adminMaternalRouter.get('/conversations', async (req, res) =>
  res.json(await care.adminListConversations(parse(schemas.conversationsQuery, req.query))),
);
adminMaternalRouter.get('/conversations/:pregnancyId/messages', async (req, res) =>
  res.json(await care.adminListMessages(String(req.params.pregnancyId), parse(schemas.messagesQuery, req.query))),
);
adminMaternalRouter.post('/conversations/:pregnancyId/messages', async (req, res) =>
  res.status(201).json(await care.adminReply(currentAdmin(req).adminId, String(req.params.pregnancyId), parse(schemas.replySchema, req.body))),
);
adminMaternalRouter.get('/waitlist', async (req, res) => res.json(await service.adminListWaitlist(parse(schemas.adminListQuery, req.query))));
