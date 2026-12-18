import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { closeDatabase } from '../../src/db/client.js';
import { adminToken, api, auth, createPackage, createUser, resetDatabase } from '../helpers.js';

/**
 * Contract tests: pin the response shapes that live clients (the Instant Doctor
 * patient app, the doctor app, the admin and the website) depend on. Written
 * before the maternal module, and they must keep passing after it.
 *
 * `exactly` = the live app must see no new or missing keys.
 * `atLeast` = additive fields are allowed (documented in docs/SYNC_MAPPING.md).
 */
afterAll(() => closeDatabase());

const sorted = (o: object) => Object.keys(o).sort();
const exactly = (o: object, keys: string[]) => expect(sorted(o)).toEqual([...keys].sort());
const atLeast = (o: object, keys: string[]) => expect(sorted(o)).toEqual(expect.arrayContaining(keys));

describe('live contracts', () => {
  beforeEach(() => resetDatabase());

  it('GET /appointments/packages: patient app package listing', async () => {
    const pkg = await createPackage({ name: 'GP', amountUsd: 10 });
    const patient = await createUser();
    const res = await api().get('/api/v1/appointments/packages').set(auth(patient.token));
    expect(res.status).toBe(200);
    exactly(res.body, ['items']);
    expect(res.body.items).toHaveLength(1);
    const item = res.body.items[0];
    exactly(item, ['id', 'name', 'type', 'description', 'durationSeconds', 'features', 'isRecommended', 'badge', 'price', 'hmo']);
    expect(item.id).toBe(pkg);
    exactly(item.price, ['amount', 'currency', 'amountUsd']);
    expect(item.price).toMatchObject({ amount: 10, currency: 'USD', amountUsd: 10 });
    expect(item.hmo).toBeNull();
  });

  it('GET /admin/appointment-packages: admin pricing page', async () => {
    await createPackage({ name: 'GP', amountUsd: 10 });
    const res = await api().get('/api/v1/admin/appointment-packages').set(auth(await adminToken()));
    expect(res.status).toBe(200);
    exactly(res.body, ['items']);
    expect(res.body.items).toHaveLength(1);
    atLeast(res.body.items[0], [
      'id', 'name', 'type', 'amountUsd', 'listAmountUsd', 'durationSeconds', 'description', 'features',
      'sortOrder', 'isRecommended', 'badge', 'isActive', 'createdAt', 'updatedAt',
    ]);
  });

  it('GET /settings: public app settings document', async () => {
    const res = await api().get('/api/v1/settings');
    expect(res.status).toBe(200);
    exactly(res.body, ['trial', 'anonymous', 'inappNotice', 'marquee', 'showMarquee', 'version', 'forceUpdate']);
  });

  it('GET /admin/me: admin identity and permissions', async () => {
    const res = await api().get('/api/v1/admin/me').set(auth(await adminToken('clinical')));
    expect(res.status).toBe(200);
    atLeast(res.body, ['id', 'name', 'email', 'role', 'roleLabel', 'roleDescription', 'status', 'mustChangePassword', 'lastLoginAt', 'permissions']);
    expect(res.body.permissions).toMatchObject({ overview: 'view', doctors: 'manage', lab_results: 'manage', appointments: 'manage', patients: 'view' });
  });

  it('GET /subscriptions/family: Family Care', async () => {
    const patient = await createUser({ country: 'NG', currency: 'NGN' });
    const res = await api().get('/api/v1/subscriptions/family').set(auth(patient.token));
    expect(res.status).toBe(200);
    exactly(res.body, ['subscription', 'price']);
    expect(res.body).toEqual({ subscription: null, price: { amount: 5000, currency: 'NGN' } });
  });

  it('waitlist and download-click: unchanged behaviour', async () => {
    const patient = await createUser();
    const status = await api().get('/api/v1/waitlist/status?latitude=6.5&longitude=3.3').set(auth(patient.token));
    expect(status.body).toEqual({ joined: false });
    const join = await api().post('/api/v1/waitlist').set(auth(patient.token)).send({ address: 'Lekki', latitude: 6.5, longitude: 3.3 });
    expect(join.status).toBe(201);
    exactly(join.body, ['id', 'userId', 'address', 'latitude', 'longitude']);
    const noAuth = await api().post('/api/v1/waitlist').send({ address: 'Lekki', latitude: 6.5, longitude: 3.3 });
    expect(noAuth.status).toBe(401);
    exactly(noAuth.body, ['error']);

    const click = await api().post('/api/v1/download-clicks').set('User-Agent', 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36').set('Content-Type', 'text/plain').send(JSON.stringify({ store: 'android', page: '/app' }));
    expect(click.status).toBe(200);
    expect(click.body).toEqual({ counted: true });
  });

  it('Mama Cares is dark by default (MATERNAL_ENABLED unset)', async () => {
    const config = await api().get('/api/v1/maternal/config');
    expect(config.body).toMatchObject({ enabled: false, landing: false, waitlist: false, killSwitch: true });
    const patient = await createUser();
    for (const res of [
      await api().get('/api/v1/maternal/pregnancy').set(auth(patient.token)),
      await api().post('/api/v1/maternal/waitlist').send({ email: 'a@example.com' }),
      await api().get('/api/v1/admin/maternal/flags').set(auth(await adminToken())),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('FEATURE_DISABLED');
    }
  });

  it('the assistant is dark by default (ASSISTANT_ENABLED unset)', async () => {
    const config = await api().get('/api/v1/assistant/config');
    expect(config.status).toBe(200);
    expect(config.body).toMatchObject({ enabled: false, mamaCares: false, outreach: false, sales: false });
    const patient = await createUser();
    for (const res of [
      await api().post('/api/v1/assistant/messages').set(auth(patient.token)).send({ text: 'hello' }),
      await api().get('/api/v1/assistant/greeting').set(auth(patient.token)),
      await api().get('/api/v1/assistant/offer').set(auth(patient.token)),
      await api().post('/api/v1/assistant/public/ask').send({ text: 'hello' }),
      await api().get('/api/v1/admin/assistant/flags').set(auth(await adminToken())),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('FEATURE_DISABLED');
    }
  });

  it('admin roles keep every permission they had before the assistant and community areas', async () => {
    const before = {
      operations: { overview: 'view', appointments: 'manage', patients: 'manage', doctors: 'manage', pharmacy: 'manage', lab_results: 'manage', hmos: 'manage', notifications: 'manage', finance: 'view', maternal: 'view' },
      finance: { overview: 'view', finance: 'manage', hmos: 'manage', appointments: 'view', patients: 'view', doctors: 'view', pharmacy: 'view', settings: 'view' },
      clinical: { overview: 'view', doctors: 'manage', lab_results: 'manage', appointments: 'manage', patients: 'view', maternal: 'manage' },
      support: { overview: 'view', patients: 'manage', appointments: 'manage', notifications: 'manage', pharmacy: 'view', lab_results: 'view', doctors: 'view', hmos: 'view', maternal: 'view' },
      marketer: { overview: 'view', blog: 'manage', mail: 'manage', notifications: 'manage' },
    } as const;
    for (const [role, permissions] of Object.entries(before)) {
      const res = await api().get('/api/v1/admin/me').set(auth(await adminToken(role as keyof typeof before)));
      const rest = { ...(res.body.permissions as Record<string, string>) };
      delete rest.assistant;
      // Added with the community; the owner approved the extra key.
      delete rest.community;
      expect(rest, role).toEqual(permissions);
    }
  });

  it('blog and care-summary public shapes', async () => {
    const posts = await api().get('/api/v1/blog/posts');
    expect(posts.status).toBe(200);
    atLeast(posts.body, ['items', 'total', 'page', 'limit', 'pages']);

    const patient = await createUser();
    const summary = await api().get('/api/v1/care-summary').set(auth(patient.token));
    expect(summary.status).toBe(200);
    atLeast(summary.body, ['person', 'medications', 'carePlans', 'labResults', 'generatedAt']);
    expect(summary.body.carePlans).toEqual([]);
  });
});
