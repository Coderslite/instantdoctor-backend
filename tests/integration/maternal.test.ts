import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The kill-switch is read when the app loads: turn Mama Cares on for this file only.
vi.hoisted(() => {
  process.env.MATERNAL_ENABLED = 'true';
});

import { closeDatabase, db } from '../../src/db/client.js';
import { doctorProfiles, maternalVitals } from '../../src/db/schema/index.js';
import { setMaternalFlags } from '../../src/modules/maternal/maternal.flags.js';
import { adminToken, api, auth, createDoctor, createPackage, createUser, inHours, resetDatabase } from '../helpers.js';

afterAll(() => closeDatabase());

const DAY = 86_400_000;
const isoDaysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString().slice(0, 10);
const as = (token: string) => ({
  get: (path: string) => api().get(`/api/v1${path}`).set(auth(token)),
  post: (path: string, body?: object) => api().post(`/api/v1${path}`).set(auth(token)).send(body ?? {}),
  put: (path: string, body: object) => api().put(`/api/v1${path}`).set(auth(token)).send(body),
  patch: (path: string, body: object) => api().patch(`/api/v1${path}`).set(auth(token)).send(body),
});
const allOn = () => setMaternalFlags({ app: true, admin: true, landing: true, waitlist: true });

/** A patient 30 weeks pregnant (first day of last period 210 days ago). */
async function pregnantPatient(overrides: Parameters<typeof createUser>[0] = {}) {
  const patient = await createUser({ country: 'NG', currency: 'NGN', ...overrides });
  const res = await as(patient.token).put('/maternal/pregnancy', { lmpDate: isoDaysAgo(210), parity: 1, bloodGroup: 'O+' });
  expect(res.status).toBe(201);
  return { ...patient, pregnancyId: res.body.pregnancy.id as string };
}

describe('maternal module', () => {
  beforeEach(() => resetDatabase());

  describe('feature flags', () => {
    it('is off until an admin turns it on, without a deploy', async () => {
      const patient = await createUser();
      expect((await api().get('/api/v1/maternal/config')).body).toMatchObject({ enabled: false, waitlist: false, killSwitch: false });
      const off = await as(patient.token).get('/maternal/pregnancy');
      expect(off.status).toBe(404);
      expect(off.body.error.code).toBe('FEATURE_DISABLED');
      expect((await as(await adminToken()).get('/admin/maternal/patients')).status).toBe(404);

      // Only the settings area may flip switches.
      expect((await as(await adminToken('clinical')).put('/admin/maternal/flags', { app: true })).status).toBe(403);
      const on = await as(await adminToken()).put('/admin/maternal/flags', { app: true, admin: true });
      expect(on.status).toBe(200);
      expect(on.body).toMatchObject({ app: true, admin: true, landing: false, waitlist: false, notifyDoctors: false });

      expect((await api().get('/api/v1/maternal/config')).body.enabled).toBe(true);
      expect((await as(patient.token).get('/maternal/pregnancy')).body).toEqual({ pregnancy: null });
    });

    it('changes only the switch it is given', async () => {
      const admin = as(await adminToken());
      await admin.put('/admin/maternal/flags', { app: true });
      const on = await admin.put('/admin/maternal/flags', { admin: true });
      expect(on.status).toBe(200);
      expect(on.body).toEqual({ app: true, admin: true, landing: false, waitlist: false, notifyDoctors: false, memories: true });
      const off = await admin.put('/admin/maternal/flags', { app: false });
      expect(off.body).toEqual({ app: false, admin: true, landing: false, waitlist: false, notifyDoctors: false, memories: true });
      expect((await admin.put('/admin/maternal/flags', {})).status).toBeGreaterThanOrEqual(400);
    });

    it('serves the clinical values with their sign-off status', async () => {
      const { body } = await api().get('/api/v1/maternal/config');
      expect(body.clinical.signOff.status).toBe('pending');
      expect(body.clinical.thresholds.bloodPressure.attention).toEqual({ systolic: 140, diastolic: 90 });
    });
  });

  describe('pregnancy profile and schedule', () => {
    beforeEach(() => allOn());

    it('stores one date, computes the other, and plans the visits still ahead', async () => {
      const patient = await pregnantPatient();
      const { body } = await as(patient.token).get('/maternal/pregnancy');
      expect(body.pregnancy).toMatchObject({
        status: 'active',
        lmpDate: isoDaysAgo(210),
        datedBy: 'lmp',
        gestation: { weeks: 30, days: 0 },
        parity: 1,
        bloodGroup: 'O+',
        isHighRisk: false,
        assignedDoctor: null,
      });
      expect(body.pregnancy.dueDate).toBe(isoDaysAgo(210 - 280));

      const visits = await as(patient.token).get('/maternal/visits');
      expect(visits.body.items.map((v: { weekOfPregnancy: number }) => v.weekOfPregnancy)).toEqual([30, 34, 36, 38, 40]);

      // Re-dating by due date replaces the upcoming visits but keeps recorded ones.
      const first = visits.body.items[0];
      expect((await as(patient.token).patch(`/maternal/visits/${first.id}`, { status: 'completed', notes: 'Clinic visit' })).body.status).toBe('completed');
      const redated = await as(patient.token).put('/maternal/pregnancy', { dueDate: isoDaysAgo(-63) }); // 31 weeks today
      expect(redated.status).toBe(200);
      expect(redated.body.pregnancy).toMatchObject({ datedBy: 'due_date', gestation: { weeks: 31, days: 0 } });
      const after = await as(patient.token).get('/maternal/visits');
      expect(after.body.items.map((v: { kind: string; status: string }) => `${v.kind}:${v.status}`)).toEqual([
        'anc_w30:completed', 'anc_w34:upcoming', 'anc_w36:upcoming', 'anc_w38:upcoming', 'anc_w40:upcoming',
      ]);
    });

    it('validates dates and is for patients only', async () => {
      const patient = await createUser();
      expect((await as(patient.token).put('/maternal/pregnancy', { parity: 1 })).status).toBe(400);
      expect((await as(patient.token).put('/maternal/pregnancy', { lmpDate: isoDaysAgo(10), dueDate: isoDaysAgo(-200) })).status).toBe(400);
      const tooOld = await as(patient.token).put('/maternal/pregnancy', { lmpDate: isoDaysAgo(400) });
      expect(tooOld.status).toBe(422);
      expect(tooOld.body.error.code).toBe('INVALID_PREGNANCY_DATES');
      const doctor = await createDoctor();
      expect((await as(doctor.token).put('/maternal/pregnancy', { lmpDate: isoDaysAgo(70) })).status).toBe(403);
    });

    it('records delivery and schedules the 1-week and 6-week checks', async () => {
      const patient = await pregnantPatient();
      const delivered = await as(patient.token).post('/maternal/pregnancy/delivery', { deliveryDate: isoDaysAgo(2) });
      expect(delivered.status).toBe(200);
      expect(delivered.body.pregnancy).toMatchObject({ status: 'postpartum', deliveryDate: isoDaysAgo(2), gestation: null });
      const visits = (await as(patient.token).get('/maternal/visits')).body.items as Array<{ phase: string; kind: string; status: string; dueDate: string }>;
      expect(visits.filter((v) => v.phase === 'antenatal').every((v) => v.status === 'cancelled')).toBe(true);
      expect(visits.filter((v) => v.phase === 'postpartum')).toEqual([
        expect.objectContaining({ kind: 'postpartum_1_week', dueDate: isoDaysAgo(2 - 7), status: 'upcoming' }),
        expect.objectContaining({ kind: 'postpartum_6_week', dueDate: isoDaysAgo(2 - 42), status: 'upcoming' }),
      ]);
      expect((await as(patient.token).post('/maternal/pregnancy/delivery', { deliveryDate: isoDaysAgo(1) })).status).toBe(409);
    });
  });

  describe('doctor assignment in rotation', () => {
    beforeEach(() => allOn());
    const doctorOf = async (token: string) => ((await as(token).get('/maternal/pregnancy')).body.pregnancy.assignedDoctor?.id ?? null) as string | null;

    it('gives every new mother a doctor, taking turns and keeping loads even', async () => {
      const ada = await createDoctor({ firstName: 'Ada' });
      const bola = await createDoctor({ firstName: 'Bola' });
      await createDoctor({ firstName: 'Pending', registrationStatus: 'pending_verification' });
      await createUser({ role: 'doctor' }); // no doctor profile: never picked
      const mothers = [await pregnantPatient(), await pregnantPatient(), await pregnantPatient(), await pregnantPatient()];
      const assigned = await Promise.all(mothers.map((m) => doctorOf(m.token)));
      expect(assigned[0]).not.toBe(assigned[1]);
      expect(assigned.filter((id) => id === ada.id)).toHaveLength(2);
      expect(assigned.filter((id) => id === bola.id)).toHaveLength(2);
      // Updating her pregnancy later keeps her doctor.
      const [first] = mothers;
      await as(first!.token).put('/maternal/pregnancy', { lmpDate: isoDaysAgo(200) });
      expect(await doctorOf(first!.token)).toBe(assigned[0]);
    });

    it('can be limited to a specialty by an admin, falling back to every doctor', async () => {
      const gp = await createDoctor();
      const obs = await createDoctor();
      await db.update(doctorProfiles).set({ specialization: 'Obstetrics & Gynaecology' }).where(eq(doctorProfiles.userId, obs.id));
      const admin = await adminToken();
      expect((await as(admin).get('/admin/maternal/assignment')).body).toEqual({ specialties: [] });
      expect((await as(await adminToken('support')).put('/admin/maternal/assignment', { specialties: ['Obstetric'] })).status).toBe(403);
      expect((await as(admin).put('/admin/maternal/assignment', { specialties: ['x'] })).status).toBe(400);
      expect((await as(admin).put('/admin/maternal/assignment', { specialties: ['Obstetric'] })).body).toEqual({ specialties: ['Obstetric'] });
      for (let i = 0; i < 3; i++) expect(await doctorOf((await pregnantPatient()).token)).toBe(obs.id);
      await as(admin).put('/admin/maternal/assignment', { specialties: ['Midwifery'] });
      expect([gp.id, obs.id]).toContain(await doctorOf((await pregnantPatient()).token));
    });

    it('still works when there are no doctors yet', async () => {
      expect(await doctorOf((await pregnantPatient()).token)).toBeNull();
    });
  });

  describe('readings, alerts and the admin queue', () => {
    beforeEach(() => allOn());

    it('raises review alerts from configured thresholds only', async () => {
      const patient = await pregnantPatient();
      const normal = await as(patient.token).post('/maternal/vitals', { systolic: 118, diastolic: 76 });
      expect(normal.status).toBe(201);
      expect(normal.body.alerts).toEqual([]);

      const raised = await as(patient.token).post('/maternal/vitals', { systolic: 145, diastolic: 88 });
      expect(raised.body.alerts).toEqual([expect.objectContaining({ kind: 'blood_pressure', severity: 'attention', status: 'open' })]);
      expect(raised.body.alerts[0].message).not.toMatch(/pre-?eclampsia|hypertension|diagnos/i);

      const severe = await as(patient.token).post('/maternal/vitals', { systolic: 150, diastolic: 112 });
      expect(severe.body.alerts[0]).toMatchObject({ kind: 'blood_pressure', severity: 'urgent' });

      const movements = await as(patient.token).post('/maternal/vitals', { fetalMovements: 6, fetalMovementMinutes: 120 });
      expect(movements.body.alerts[0]).toMatchObject({ kind: 'fetal_movement', severity: 'urgent' });

      await db.insert(maternalVitals).values({ id: 'w1', pregnancyId: patient.pregnancyId, userId: patient.id, weightKg: 70, measuredAt: new Date(Date.now() - 7 * DAY) });
      const weight = await as(patient.token).post('/maternal/vitals', { weightKg: 72.5 });
      expect(weight.body.alerts[0]).toMatchObject({ kind: 'weight_gain', severity: 'attention' });

      const vitals = await as(patient.token).get('/maternal/vitals');
      expect(vitals.body.items).toHaveLength(6);
      expect((await as(patient.token).post('/maternal/vitals', { systolic: 120 })).status).toBe(400);
    });

    it('puts alerts in the admin queue with the assigned doctor; acknowledge, escalate, resolve', async () => {
      const patient = await pregnantPatient();
      const doctor = await createDoctor({ firstName: 'Ada' });
      const other = await createDoctor({ firstName: 'Bola' });
      const clinical = await adminToken('clinical');

      const assigned = await as(clinical).patch(`/admin/maternal/patients/${patient.pregnancyId}`, { assignedDoctorId: doctor.id });
      expect(assigned.status).toBe(200);
      expect(assigned.body.assignedDoctor).toMatchObject({ id: doctor.id, firstName: 'Ada' });

      await as(patient.token).post('/maternal/vitals', { systolic: 150, diastolic: 112 });
      const redFlag = await as(patient.token).post('/maternal/alerts', { symptoms: ['bleeding', 'headache'] });
      expect(redFlag.status).toBe(201);
      expect(redFlag.body).toMatchObject({ kind: 'red_flag', severity: 'urgent', assignedDoctor: { id: doctor.id } });

      const queue = await as(clinical).get('/admin/maternal/alerts?status=open');
      expect(queue.body.total).toBe(2);
      expect(queue.body.items.every((a: { assignedDoctor: { id: string } }) => a.assignedDoctor.id === doctor.id)).toBe(true);
      expect(queue.body.items[0].patient).toMatchObject({ id: patient.id });
      expect(queue.body.items[0].details.signOff).toBe('pending');

      const alertId = queue.body.items[0].id;
      expect((await as(clinical).post(`/admin/maternal/alerts/${alertId}/acknowledge`, { note: 'Called patient' })).body.status).toBe('acknowledged');
      const escalated = await as(clinical).post(`/admin/maternal/alerts/${alertId}/escalate`, { doctorId: other.id });
      expect(escalated.body).toMatchObject({ status: 'escalated', assignedDoctor: { id: other.id } });
      expect((await as(clinical).post(`/admin/maternal/alerts/${alertId}/escalate`, { doctorId: patient.id })).status).toBe(400);
      expect((await as(clinical).post(`/admin/maternal/alerts/${alertId}/resolve`)).body.status).toBe('resolved');
      expect((await as(clinical).post(`/admin/maternal/alerts/${alertId}/acknowledge`)).status).toBe(409);

      // The doctor's view flags the urgent alert that is still open.
      const mine = await as(doctor.token).get('/maternal/doctor/patients');
      expect(mine.body.items).toEqual([expect.objectContaining({ id: patient.pregnancyId, hasUrgentAlert: true })]);

      // Patients list shows urgent ones first; detail has everything.
      const list = await as(clinical).get('/admin/maternal/patients');
      expect(list.body.items[0]).toMatchObject({ id: patient.pregnancyId, urgentOpenAlerts: 1 });
      const detail = await as(clinical).get(`/admin/maternal/patients/${patient.pregnancyId}`);
      expect(detail.body.vitals).toHaveLength(1);
      expect(detail.body.alerts).toHaveLength(2);
      expect(detail.body.visits.length).toBeGreaterThan(0);
    });

    it('follows the admin roles: support views, marketer sees nothing', async () => {
      await pregnantPatient();
      const support = await adminToken('support');
      expect((await as(support).get('/admin/maternal/alerts')).status).toBe(200);
      const queue = await as(await adminToken()).get('/admin/maternal/alerts');
      expect(queue.status).toBe(200);
      expect((await as(await adminToken('marketer')).get('/admin/maternal/patients')).status).toBe(403);
      expect((await as(await adminToken('operations')).get('/admin/maternal/patients')).status).toBe(200);
      const me = await as(await adminToken('clinical')).get('/admin/me');
      expect(me.body.permissions.maternal).toBe('manage');
    });

    it('lets only a doctor caring for the patient set the high-risk flag', async () => {
      const patient = await pregnantPatient();
      const doctor = await createDoctor();
      const stranger = await createDoctor();
      await as(await adminToken()).patch(`/admin/maternal/patients/${patient.pregnancyId}`, { assignedDoctorId: doctor.id });

      expect((await as(patient.token).put(`/maternal/doctor/patients/${patient.pregnancyId}/high-risk`, { isHighRisk: true })).status).toBe(403);
      expect((await as(stranger.token).put(`/maternal/doctor/patients/${patient.pregnancyId}/high-risk`, { isHighRisk: true })).status).toBe(403);
      const set = await as(doctor.token).put(`/maternal/doctor/patients/${patient.pregnancyId}/high-risk`, { isHighRisk: true, note: 'Previous caesarean' });
      expect(set.status).toBe(200);
      expect(set.body).toMatchObject({ isHighRisk: true, highRiskNote: 'Previous caesarean' });
      expect((await as(patient.token).get('/maternal/pregnancy')).body.pregnancy.isHighRisk).toBe(true);
      // There is no admin or patient route that sets it.
      expect((await as(await adminToken()).patch(`/admin/maternal/patients/${patient.pregnancyId}`, { isHighRisk: false })).status).toBe(400);
    });
  });

  describe('maternal call types', () => {
    beforeEach(() => allOn());

    it('are admin-managed and hidden from Instant Doctor; booking is for Mama Cares Plus members only', async () => {
      const idPackage = await createPackage({ name: 'GP', amountUsd: 10 });
      const admin = await adminToken();

      const created = await as(admin).post('/admin/maternal/packages', {
        name: 'Obstetric consultation', type: 'standard', amountUsd: 20, durationMinutes: 30,
        features: { allowFamilyCredit: false },
      });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({ programme: 'maternal', amountUsd: 20, isActive: true, sortOrder: 0 });
      const maternalPackage = created.body.id as string;

      // A price edit changes only the price.
      await as(admin).patch(`/admin/maternal/packages/${maternalPackage}`, { isActive: true, sortOrder: 5 });
      const edited = await as(admin).patch(`/admin/maternal/packages/${maternalPackage}`, { amountUsd: 24 });
      expect(edited.body).toMatchObject({ amountUsd: 24, sortOrder: 5 });
      expect((await as(admin).patch(`/admin/maternal/packages/${idPackage}`, { amountUsd: 1 })).status).toBe(404);

      // Instant Doctor listings are unchanged.
      const patient = await pregnantPatient();
      const idList = await as(patient.token).get('/appointments/packages');
      expect(idList.body.items.map((p: { id: string }) => p.id)).toEqual([idPackage]);
      const adminIdList = await as(admin).get('/admin/appointment-packages');
      expect(adminIdList.body.items.map((p: { id: string }) => p.id)).toEqual([idPackage]);

      // Mama Cares listing: same regional rules ($24 → 50% → ₦1,500/$ = ₦18,000).
      const mcList = await as(patient.token).get('/maternal/packages');
      expect(mcList.body.items).toEqual([expect.objectContaining({ id: maternalPackage, price: { amount: 18_000, currency: 'NGN', amountUsd: 12 } })]);

      // Calls are included in the plan, never paid per call: a non-member is sent to the plan.
      const book = await api().post('/api/v1/maternal/appointments').set(auth(patient.token)).set('Idempotency-Key', 'mc-call-0001')
        .send({ startTime: inHours(5).toISOString(), complaint: '30-week review' });
      expect(book.status).toBe(422); // no doctor in this test, so matching comes first
      expect(book.body.error.code).toBe('NO_DOCTOR');
    });
  });

  describe('waitlist and content', () => {
    it('takes waitlist sign-ups only when switched on, once per email', async () => {
      await setMaternalFlags({ waitlist: false });
      expect((await api().post('/api/v1/maternal/waitlist').send({ email: 'amara@example.com' })).status).toBe(404);
      await setMaternalFlags({ waitlist: true, admin: true });
      expect((await api().post('/api/v1/maternal/waitlist').send({ email: 'Amara@Example.com', country: 'ng', source: 'website' })).status).toBe(201);
      const again = await api().post('/api/v1/maternal/waitlist').send({ email: 'amara@example.com' });
      expect(again.status).toBe(200);
      expect(again.body).toEqual({ joined: true });
      const list = await as(await adminToken('clinical')).get('/admin/maternal/waitlist');
      expect(list.body).toMatchObject({ total: 1, items: [expect.objectContaining({ email: 'amara@example.com', country: 'NG' })] });
    });

    it('publishes admin-written content only once published', async () => {
      await allOn();
      const admin = await adminToken();
      const draft = await as(admin).post('/admin/maternal/content', { kind: 'baby_week', week: 30, title: 'Week 30', body: 'Written by the content team.' });
      expect(draft.status).toBe(201);
      expect((await api().get('/api/v1/maternal/content?kind=baby_week')).body.items).toEqual([]);
      await as(admin).patch(`/admin/maternal/content/${draft.body.id}`, { status: 'published' });
      const published = await api().get('/api/v1/maternal/content?week=30');
      expect(published.body.items).toEqual([expect.objectContaining({ id: draft.body.id, status: 'published', week: 30 })]);
      expect((await api().delete(`/api/v1/admin/maternal/content/${draft.body.id}`).set(auth(admin))).status).toBe(204);
    });
  });
});
