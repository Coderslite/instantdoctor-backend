import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.MATERNAL_ENABLED = 'true';
});

import { closeDatabase, db } from '../../src/db/client.js';
import { appointments, doctorProfiles, maternalSubscriptions, prescriptionItems, prescriptions } from '../../src/db/schema/index.js';
import { newId } from '../../src/lib/ids.js';
import { registerPaymentProvider } from '../../src/integrations/payments/registry.js';
import type { PaymentProvider, VerifyResult } from '../../src/integrations/payments/types.js';
import { setMaternalFlags } from '../../src/modules/maternal/maternal.flags.js';
import { adminToken, api, auth, createDoctor, createUser, resetDatabase } from '../helpers.js';

afterAll(() => closeDatabase());

const DAY = 86_400_000;
const isoDaysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString().slice(0, 10);
const as = (token: string) => ({
  get: (path: string) => api().get(`/api/v1${path}`).set(auth(token)),
  post: (path: string, body?: object) => api().post(`/api/v1${path}`).set(auth(token)).send(body ?? {}),
  put: (path: string, body: object) => api().put(`/api/v1${path}`).set(auth(token)).send(body),
  patch: (path: string, body: object) => api().patch(`/api/v1${path}`).set(auth(token)).send(body),
});

class FakePaystack implements PaymentProvider {
  readonly name = 'paystack' as const;
  outcome: () => VerifyResult = () => ({ outcome: 'pending', amountMinor: 0, currency: 'NGN', providerReference: null });
  async initialize(input: { reference: string }) {
    return { providerReference: null, clientAction: { type: 'redirect' as const, authorizationUrl: `https://checkout.test/${input.reference}` } };
  }
  async verify() {
    return this.outcome();
  }
  parseWebhook(): never {
    throw new Error('not used');
  }
}

/** A Nigerian mother 30 weeks pregnant, assigned to `doctor` (the only doctor). */
async function mother() {
  const patient = await createUser({ country: 'NG', currency: 'NGN', firstName: 'Ife' });
  const res = await as(patient.token).put('/maternal/pregnancy', { lmpDate: isoDaysAgo(210) });
  expect(res.status).toBe(201);
  return { ...patient, pregnancyId: res.body.pregnancy.id as string };
}

/** Next given ISO weekday (1 = Monday) at least 2 days ahead, as YYYY-MM-DD. */
function nextWeekday(iso: number) {
  const d = new Date(Date.now() + 2 * DAY);
  while (((d.getUTCDay() + 6) % 7) + 1 !== iso) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

describe('BumpCare MVP', () => {
  beforeEach(async () => {
    await resetDatabase();
    await setMaternalFlags({ app: true, admin: true });
  });

  it('keeps what she tells the app about herself on her pregnancy', async () => {
    await createDoctor();
    const m = await mother();
    const saved = await as(m.token).put('/maternal/pregnancy', {
      babyNickname: 'Bean',
      birthFacility: 'Lagoon Hospital',
      emergencyContacts: [{ id: 'ec1', name: 'Chidi', relationship: 'Husband', phone: '+2348055550198', isPrimary: true }],
      conditions: ['Anaemia'],
      pregnancyHistory: 'First pregnancy.',
      preferences: { preferredContact: 'Chat first', glucoseMonitoring: true },
    });
    expect(saved.status).toBe(200);
    expect(saved.body.pregnancy).toMatchObject({
      babyNickname: 'Bean',
      birthFacility: 'Lagoon Hospital',
      conditions: ['Anaemia'],
      emergencyContacts: [expect.objectContaining({ name: 'Chidi', isPrimary: true })],
      preferences: { preferredContact: 'Chat first', glucoseMonitoring: true },
    });
    // Sending only one field leaves the rest alone; dates are not touched.
    const again = await as(m.token).put('/maternal/pregnancy', { babyNickname: 'Peanut' });
    expect(again.body.pregnancy).toMatchObject({ babyNickname: 'Peanut', birthFacility: 'Lagoon Hospital', gestation: { weeks: 30 } });
  });

  it('keeps her medicine dose log, for her own medicines only, and shows it to her doctor', async () => {
    const doctor = await createDoctor();
    const m = await mother();
    const other = await createUser();
    /** A prescription from `doctor` for `userId`, returning its one item's id. */
    const prescribe = async (userId: string, name: string) => {
      const appointmentId = newId();
      await db.insert(appointments).values({
        id: appointmentId, userId, doctorId: doctor.id, symptoms: [], status: 'completed', packageLabel: 'Standard',
        startTime: new Date(Date.now() - 2 * 3_600_000), endTime: new Date(Date.now() - 3_600_000), price: 0, currency: 'NGN', isPaid: true,
      });
      const prescriptionId = newId();
      await db.insert(prescriptions).values({ id: prescriptionId, appointmentId, userId, doctorId: doctor.id, prescription: name });
      const itemId = newId();
      await db.insert(prescriptionItems).values({ id: itemId, prescriptionId, name, strength: '200mg', directions: 'Once daily' });
      return itemId;
    };
    const mine = await prescribe(m.id, 'Ferrous sulfate');
    const theirs = await prescribe(other.id, 'Amoxicillin');

    const logged = await as(m.token).post('/maternal/doses', { prescriptionItemId: mine });
    expect(logged.status).toBe(201);
    expect(logged.body).toMatchObject({ prescriptionItemId: mine, medicineName: 'Ferrous sulfate 200mg' });
    expect((await as(m.token).post('/maternal/doses', { prescriptionItemId: theirs })).status).toBe(404);
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
    expect((await as(m.token).post('/maternal/doses', { prescriptionItemId: mine, takenAt: tomorrow })).status).toBe(400);

    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    await as(m.token).post('/maternal/doses', { prescriptionItemId: mine, takenAt: yesterday });
    expect((await as(m.token).get('/maternal/doses')).body.items).toHaveLength(2);
    const today = new Date(Date.now() - 3_600_000).toISOString();
    expect((await as(m.token).get(`/maternal/doses?since=${today}`)).body.items).toEqual([expect.objectContaining({ id: logged.body.id })]);

    const seen = await as(doctor.token).get(`/maternal/doctor/patients/${m.pregnancyId}`);
    expect(seen.body.doses).toHaveLength(2);

    expect((await api().delete(`/api/v1/maternal/doses/${logged.body.id}`).set(auth(other.token))).status).toBe(404);
    expect((await api().delete(`/api/v1/maternal/doses/${logged.body.id}`).set(auth(m.token))).status).toBe(204);
    expect((await as(m.token).get('/maternal/doses')).body.items).toHaveLength(1);
  });

  it('keeps her symptom diary and birth-prep ticks', async () => {
    const m = await mother();
    expect((await as(m.token).post('/maternal/symptoms', { mood: 'okay', severity: 'mild', symptoms: ['Back ache'], notes: 'After work' })).status).toBe(201);
    expect((await as(m.token).post('/maternal/symptoms', { mood: 'calm', severity: 'mild' })).status).toBe(400);
    expect((await as(m.token).get('/maternal/symptoms')).body.items).toEqual([expect.objectContaining({ mood: 'okay', symptoms: ['Back ache'] })]);

    await as(m.token).put('/maternal/birth-prep', { done: { 'bag/charger': true, 'bag/wrapper': true } });
    const after = await as(m.token).put('/maternal/birth-prep', { done: { 'bag/charger': false } });
    expect(after.body).toEqual({ done: { 'bag/wrapper': true } });
    expect((await as(m.token).put('/maternal/birth-prep', { done: { 'no slash': true } })).status).toBe(400);
  });

  it('lets a member chat with her doctor; the care team answers from the admin', async () => {
    const doctor = await createDoctor({ firstName: 'Ada', lastName: 'Okafor' });
    const m = await mother();

    // Reading is free; writing is part of BumpCare Plus.
    expect((await as(m.token).get('/maternal/messages')).body).toEqual({ items: [], unread: 0 });
    const locked = await as(m.token).post('/maternal/messages', { body: 'Hello doctor' });
    expect(locked.status).toBe(403);
    expect(locked.body.error.code).toBe('MEMBERSHIP_REQUIRED');

    const plan = await as(m.token).get('/maternal/subscription');
    expect(plan.body).toMatchObject({ subscription: null, plan: { trialAvailable: true, trialDays: 7, price: { currency: 'NGN' } } });
    const trial = await as(m.token).post('/maternal/subscription/trial');
    expect(trial.status).toBe(201);
    expect(trial.body.subscription).toMatchObject({ status: 'trialing', isMember: true, onTrial: true });
    expect((await as(m.token).post('/maternal/subscription/trial')).status).toBe(409);

    const sent = await as(m.token).post('/maternal/messages', { body: 'My feet are swollen' });
    expect(sent.status).toBe(201);
    expect(sent.body).toMatchObject({ senderKind: 'patient', senderName: 'Ife User', body: 'My feet are swollen', readAt: null });
    expect((await as(m.token).post('/maternal/messages', {})).status).toBe(400);

    // The admin inbox shows it waiting; a support admin can read but not reply.
    const clinical = await adminToken('clinical');
    const inbox = await as(clinical).get('/admin/maternal/conversations?waiting=true');
    expect(inbox.body.items).toEqual([
      expect.objectContaining({ pregnancyId: m.pregnancyId, waiting: 1, assignedDoctor: expect.objectContaining({ id: doctor.id }) }),
    ]);
    expect((await as(await adminToken('support')).post(`/admin/maternal/conversations/${m.pregnancyId}/messages`, { body: 'x' })).status).toBe(403);
    const staff = await as(clinical).post(`/admin/maternal/conversations/${m.pregnancyId}/messages`, { body: 'Please rest with your feet up.' });
    expect(staff.status).toBe(201);
    expect(staff.body.senderName).toMatch(/Care team/);
    expect((await as(clinical).get('/admin/maternal/conversations?waiting=true')).body.items).toEqual([]);

    // Her doctor (doctor app) sees the same thread and can reply; other doctors can't.
    const reply = await as(doctor.token).post(`/maternal/doctor/patients/${m.pregnancyId}/messages`, { body: 'I will check on you tomorrow.' });
    expect(reply.body.senderName).toBe('Dr Ada Okafor');
    const other = await createDoctor();
    expect((await as(other.token).get(`/maternal/doctor/patients/${m.pregnancyId}/messages`)).status).toBe(404);

    const thread = await as(m.token).get('/maternal/messages');
    expect(thread.body.unread).toBe(2);
    expect(thread.body.items.map((x: { senderKind: string }) => x.senderKind)).toEqual(['patient', 'staff', 'doctor']);
    expect(thread.body.items[0].readAt).not.toBeNull();
    expect((await as(m.token).post('/maternal/messages/read')).status).toBe(204);
    expect((await as(m.token).get('/maternal/messages')).body.unread).toBe(0);

    // Cancelling stops renewal but keeps access until the trial ends.
    const cancelled = await as(m.token).post('/maternal/subscription/cancel');
    expect(cancelled.body.subscription).toMatchObject({ status: 'cancelled', isMember: true });
    expect((await as(m.token).post('/maternal/messages', { body: 'Still here' })).status).toBe(201);
    await db.update(maternalSubscriptions).set({ trialEndsAt: new Date(Date.now() - 1000) });
    expect((await as(m.token).get('/maternal/subscription')).body.subscription).toMatchObject({ status: 'expired', isMember: false });
    expect((await as(m.token).post('/maternal/messages', { body: 'Hello?' })).status).toBe(403);
  });

  it('the admin chooses which features need the plan; safety never does, and saved things stay hers', async () => {
    await createDoctor();
    const m = await mother();
    const admin = await adminToken();
    // Today's rule by default: only the doctor is paid.
    expect((await as(m.token).get('/maternal/subscription')).body.plan.paidFeatures).toEqual(['doctor_calls', 'doctor_chat']);
    expect((await as(m.token).put('/maternal/birth-prep', { done: { 'bag/charger': true } })).status).toBe(200);

    // Birth prep in the plan, doctor messages free.
    const saved = await as(admin).put('/admin/maternal/plan', { paidFeatures: ['birth_prep'] });
    expect(saved.body.paidFeatures).toEqual(['birth_prep']);
    expect((await as(admin).put('/admin/maternal/plan', { paidFeatures: ['help_now'] })).status).toBe(400);
    expect((await as(admin).put('/admin/maternal/plan', { paidFeatures: ['doctor_calls'] })).status).toBe(400);
    expect((await as(m.token).get('/maternal/subscription')).body.plan.paidFeatures).toEqual(['doctor_calls', 'birth_prep']);

    const locked = await as(m.token).put('/maternal/birth-prep', { done: { 'bag/wrapper': true } });
    expect(locked.status).toBe(403);
    expect(locked.body.error.code).toBe('MEMBERSHIP_REQUIRED');
    // What she ticked before is still there to read.
    expect((await as(m.token).get('/maternal/birth-prep')).body).toEqual({ done: { 'bag/charger': true } });
    expect((await as(m.token).post('/maternal/messages', { body: 'Hello doctor' })).status).toBe(201);
    // Safety stays free whatever the admin chooses.
    expect((await as(m.token).post('/maternal/symptoms', { mood: 'okay', severity: 'mild', symptoms: ['Headache'] })).status).toBe(201);

    // With the plan, it opens again.
    await as(m.token).post('/maternal/subscription/trial');
    expect((await as(m.token).put('/maternal/birth-prep', { done: { 'bag/wrapper': true } })).status).toBe(200);
  });

  it('takes payment for the plan through the payments API, at the admin price', async () => {
    const provider = new FakePaystack();
    registerPaymentProvider(provider);
    const m = await mother();
    const admin = await adminToken();
    const settings = await as(admin).put('/admin/maternal/plan', { priceNgn: 12_000, priceUsd: 8, trialDays: 7 });
    expect(settings.status).toBe(200);
    expect(settings.body).toMatchObject({ priceNgn: 12_000, callsPerPeriod: null, callHours: { timeZone: 'Africa/Lagos' } });
    expect((await as(admin).put('/admin/maternal/plan', { priceNgn: -1 })).status).toBe(400);
    // A partial save keeps what was saved before.
    const hours = await as(admin).put('/admin/maternal/plan', { callHours: { startHour: 8 } });
    expect(hours.body).toMatchObject({ priceNgn: 12_000, priceUsd: 8, callHours: { startHour: 8, endHour: 17 } });
    // Prices sit with settings: the clinical team can read them but not change them.
    const clinical = await adminToken('clinical');
    expect((await as(clinical).get('/admin/maternal/plan')).status).toBe(200);
    expect((await as(clinical).put('/admin/maternal/plan', { priceNgn: 1 })).status).toBe(403);

    const init = await api().post('/api/v1/payments').set(auth(m.token)).set('Idempotency-Key', 'mcplan-0001')
      .send({ purpose: 'maternal_subscription', provider: 'paystack' });
    expect(init.status, JSON.stringify(init.body)).toBe(201);
    expect(init.body.payment).toMatchObject({ purpose: 'maternal_subscription', amount: 12_000, currency: 'NGN' });
    expect(init.body.clientAction.authorizationUrl).toMatch(/checkout\.test/);
    expect((await as(m.token).get('/maternal/subscription')).body.subscription).toBeNull();

    provider.outcome = () => ({ outcome: 'succeeded', amountMinor: 1_200_000, currency: 'NGN', providerReference: 'p1' });
    const verified = await api().post(`/api/v1/payments/${init.body.payment.reference}/verify`).set(auth(m.token));
    expect(verified.body.status).toBe('succeeded');
    const sub = (await as(m.token).get('/maternal/subscription')).body;
    expect(sub.subscription).toMatchObject({ status: 'active', isMember: true, onTrial: false });
    // Paying again adds a period instead of starting over.
    const end1 = new Date(sub.subscription.currentPeriodEnd).getTime();
    const init2 = await api().post('/api/v1/payments').set(auth(m.token)).set('Idempotency-Key', 'mcplan-0002')
      .send({ purpose: 'maternal_subscription', provider: 'paystack' });
    await api().post(`/api/v1/payments/${init2.body.payment.reference}/verify`).set(auth(m.token));
    const end2 = new Date((await as(m.token).get('/maternal/subscription')).body.subscription.currentPeriodEnd).getTime();
    expect(Math.round((end2 - end1) / DAY)).toBe(30);

    // Admins see members and can grant one.
    const other = await mother();
    const granted = await as(admin).post('/admin/maternal/subscriptions/grant', { userId: other.id });
    expect(granted.body.subscription).toMatchObject({ isMember: true, granted: true });
    expect((await as(admin).get('/admin/maternal/subscriptions?status=member')).body.total).toBe(2);
  });

  it('gives her doctor her whole record, and nobody else', async () => {
    const doctor = await createDoctor({ firstName: 'Ada', lastName: 'Okafor' });
    const m = await mother();
    await as(m.token).post('/maternal/subscription/trial');
    await as(m.token).post('/maternal/vitals', { systolic: 145, diastolic: 88 });
    await as(m.token).post('/maternal/symptoms', { mood: 'okay', severity: 'mild', symptoms: ['Headache'] });
    const visit = (await as(m.token).get('/maternal/visits')).body.items[0];
    await as(m.token).patch(`/maternal/visits/${visit.id}`, { status: 'completed', notes: 'BP checked, iron tablets' });
    await as(m.token).post('/maternal/messages', { body: 'Is my BP okay?' });

    const list = await as(doctor.token).get('/maternal/doctor/patients');
    expect(list.body.items).toEqual([
      expect.objectContaining({ id: m.pregnancyId, patient: expect.objectContaining({ firstName: 'Ife' }), waiting: 1, openAlerts: 1, lastMessageAt: expect.any(String) }),
    ]);

    const one = await as(doctor.token).get(`/maternal/doctor/patients/${m.pregnancyId}`);
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({
      id: m.pregnancyId,
      gestation: expect.objectContaining({ weeks: 30 }),
      vitals: [expect.objectContaining({ systolic: 145, diastolic: 88 })],
      alerts: [expect.objectContaining({ kind: 'blood_pressure', severity: 'attention', status: 'open' })],
      symptoms: [expect.objectContaining({ symptoms: ['Headache'] })],
      calls: [],
    });
    expect(one.body.visits.find((v: { id: string }) => v.id === visit.id)).toMatchObject({ status: 'completed', notes: 'BP checked, iron tablets' });
    // Her name only, as elsewhere in the doctor app; no admin notes on alerts.
    expect(Object.keys(one.body.patient).sort()).toEqual(['firstName', 'id', 'lastName']);
    expect(one.body.alerts[0]).not.toHaveProperty('adminNote');

    // Replying clears what is waiting.
    await as(doctor.token).post(`/maternal/doctor/patients/${m.pregnancyId}/messages`, { body: 'Yes, but rest today.' });
    expect((await as(doctor.token).get('/maternal/doctor/patients')).body.items[0].waiting).toBe(0);

    const other = await createDoctor();
    expect((await as(other.token).get(`/maternal/doctor/patients/${m.pregnancyId}`)).status).toBe(404);
    expect((await as(m.token).get(`/maternal/doctor/patients/${m.pregnancyId}`)).status).toBe(403);
  });

  it('assigns doctors open for booking, and offers no times when hers is closed', async () => {
    const closed = await createDoctor({ firstName: 'Closed' });
    await db.update(doctorProfiles).set({ isAvailable: false }).where(eq(doctorProfiles.userId, closed.id));
    const open = await createDoctor({ firstName: 'Open' });
    const admin = await adminToken();
    await as(admin).post('/admin/maternal/packages', { name: 'Call with your doctor', type: 'standard', amountUsd: 20, durationMinutes: 30, features: { allowFamilyCredit: false } });

    // Both carry no mothers, so turns alone would not decide: availability does.
    const first = await mother();
    expect((await as(first.token).get('/maternal/pregnancy')).body.pregnancy.assignedDoctor.id).toBe(open.id);
    const day = nextWeekday(1);
    expect((await as(first.token).get(`/maternal/slots?date=${day}`)).body).toMatchObject({ doctorAvailable: true });

    // Her doctor is later closed for booking: say so rather than offer times that fail.
    await db.update(doctorProfiles).set({ isAvailable: false }).where(eq(doctorProfiles.userId, open.id));
    const slots = await as(first.token).get(`/maternal/slots?date=${day}`);
    expect(slots.body).toMatchObject({ doctorAvailable: false, durationMinutes: 30, slots: [] });

    // With nobody open, a new mother still gets a doctor.
    const second = await mother();
    expect((await as(second.token).get('/maternal/pregnancy')).body.pregnancy.assignedDoctor).not.toBeNull();
  });

  it('books calls with her own doctor at no charge, within the plan', async () => {
    const doctor = await createDoctor({ firstName: 'Ada' });
    const m = await mother();
    const admin = await adminToken();
    await as(admin).put('/admin/maternal/plan', { callsPerPeriod: 1, doctorEarningPerCallNgn: 2_500 });
    const pkg = await as(admin).post('/admin/maternal/packages', { name: 'Call with your doctor', type: 'standard', amountUsd: 20, durationMinutes: 30, features: { allowFamilyCredit: false } });
    expect(pkg.status).toBe(201);

    const day = nextWeekday(1); // a Monday: inside default call hours
    const slots = await as(m.token).get(`/maternal/slots?date=${day}`);
    expect(slots.body).toMatchObject({ timeZone: 'Africa/Lagos', durationMinutes: 30 });
    expect(slots.body.slots).toHaveLength(16); // 09:00–17:00 Lagos in 30-minute steps
    expect(slots.body.slots[0].start).toBe(`${day}T08:00:00.000Z`); // 09:00 WAT
    expect((await as(m.token).get(`/maternal/slots?date=${nextWeekday(7)}`)).body.slots).toEqual([]); // Sunday off

    const book = (key: string, start: string) =>
      api().post('/api/v1/maternal/appointments').set(auth(m.token)).set('Idempotency-Key', key).send({ startTime: start, complaint: 'Swollen feet' });
    const c0 = await book('mc-call-0000', slots.body.slots[2].start);
    expect(c0.status, JSON.stringify(c0.body)).toBe(403); // not a member yet
    await as(m.token).post('/maternal/subscription/trial');
    const call = await book('mc-call-0001', slots.body.slots[2].start);
    expect(call.status).toBe(201);
    expect(call.body).toMatchObject({ status: 'pending', title: 'Call with your doctor', doctor: expect.objectContaining({ id: doctor.id }), canChange: true });
    const [row] = await db.select().from(appointments).where(eq(appointments.id, call.body.id));
    expect(row).toMatchObject({ price: 0, isPaid: true, doctorId: doctor.id, doctorEarning: 2_500, currency: 'NGN', isSubscriptionCredit: false });
    expect(row!.maternalSubscriptionId).not.toBeNull();
    expect((await book('mc-call-0001', slots.body.slots[2].start)).body.id).toBe(call.body.id); // same key: same booking

    // The slot is now taken, and the plan's one call is used.
    const after = await as(m.token).get(`/maternal/slots?date=${day}`);
    expect(after.body.slots[2].available).toBe(false);
    const limit = await book('mc-call-0002', slots.body.slots[5].start);
    expect(limit.status).toBe(409);
    expect(limit.body.error.code).toBe('CALL_LIMIT_REACHED');

    const moved = await as(m.token).patch(`/maternal/appointments/${call.body.id}`, { startTime: slots.body.slots[4].start });
    expect(moved.body.startTime).toBe(slots.body.slots[4].start);
    const cancelled = await as(m.token).post(`/maternal/appointments/${call.body.id}/cancel`);
    expect(cancelled.body.status).toBe('cancelled');
    // The call went back to her plan.
    expect((await book('mc-call-0003', slots.body.slots[6].start)).status).toBe(201);
    expect((await as(m.token).get('/maternal/appointments')).body.items).toHaveLength(2);
    // Instant Doctor's own list still shows them as her appointments, unchanged.
    expect((await as(m.token).get('/appointments')).status).toBe(200);
  });
});
