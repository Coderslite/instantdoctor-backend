import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.MATERNAL_ENABLED = 'true';
});

import { closeDatabase, db } from '../../src/db/client.js';
import * as t from '../../src/db/schema/index.js';
import { newId } from '../../src/lib/ids.js';
import { COMMUNITY_CONFIG } from '../../src/modules/community/community.config.js';
import { setCommunityFlags, type CommunityFlags } from '../../src/modules/community/community.flags.js';
import { communityNoticesSettled } from '../../src/modules/community/community.notify.js';
import { setPhoneRequiredForTests } from '../../src/modules/community/community.phone.js';
import { signAdminAccessToken } from '../../src/lib/tokens.js';
import { setMaternalFlags } from '../../src/modules/maternal/maternal.flags.js';
import { api, auth, createUser, resetDatabase } from '../helpers.js';

/** Community photos and emoji reactions, and the private memory book. */

const HOUR = 3_600_000;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);

const flags = (patch: Partial<CommunityFlags>) => db.transaction((tx) => setCommunityFlags(tx, patch));
const call = (token: string, method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: object) => {
  const req = api()[method](`/api/v1${path}`).set(auth(token));
  return body ? req.send(body) : req;
};
const C$ = (token: string, method: Parameters<typeof call>[1], path: string, body?: object) => call(token, method, `/community${path}`, body);
const code = (res: { body: { error?: { code?: string }; code?: string } }) => res.body.error?.code ?? res.body.code;

async function upload(token: string, purpose: string) {
  const res = await api().post('/api/v1/uploads').set(auth(token)).field('purpose', purpose).attach('file', PNG, { filename: 'photo.png', contentType: 'image/png' });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

async function group() {
  const id = newId();
  await db.insert(t.communityGroups).values({ id, slug: id.toLowerCase(), kind: 'general', name: 'Everyone' });
  return id;
}

async function member(groupId: string) {
  const user = await createUser({ createdAt: new Date(Date.now() - 48 * HOUR), country: 'NG' });
  await C$(user.token, 'post', '/rules/accept', { version: COMMUNITY_CONFIG.rules.version }).expect(200);
  await C$(user.token, 'post', `/groups/${groupId}/join`).expect(200);
  return user;
}

beforeEach(async () => {
  await resetDatabase();
  setPhoneRequiredForTests(false);
  await flags({ community: true, community_posting: true, community_photos: true, community_reactions: true, community_kill_switch: false });
});
afterEach(async () => {
  await communityNoticesSettled();
  setPhoneRequiredForTests(undefined);
});
afterAll(() => closeDatabase());

describe('community photos', () => {
  it('a post can be photos only; they come back in order, to members only', async () => {
    const g = await group();
    const ada = await member(g);
    const [one, two] = [await upload(ada.token, 'community_image'), await upload(ada.token, 'community_image')];
    const res = await C$(ada.token, 'post', `/groups/${g}/posts`, { images: [{ fileId: one, width: 800, height: 600 }, { fileId: two }] }).expect(201);
    expect(res.body.post.images).toHaveLength(2);
    expect(res.body.post.images[0]).toMatchObject({ width: 800, height: 600 });
    expect(res.body.post.images[0].url).toBeTruthy();

    const feed = await C$(ada.token, 'get', `/groups/${g}/posts?sort=newest`).expect(200);
    expect(feed.body.items[0].images.map((i: { width: number | null }) => i.width)).toEqual([800, null]);
  });

  it('refuses photos that are not hers, of another kind, or already posted', async () => {
    const g = await group();
    const [ada, bola] = [await member(g), await member(g)];
    const hers = await upload(bola.token, 'community_image');
    const avatar = await upload(ada.token, 'avatar');
    const mine = await upload(ada.token, 'community_image');

    expect(code(await C$(ada.token, 'post', `/groups/${g}/posts`, { body: 'x', images: [{ fileId: hers }] }))).toBe('FILE_NOT_USABLE');
    expect(code(await C$(ada.token, 'post', `/groups/${g}/posts`, { body: 'x', images: [{ fileId: avatar }] }))).toBe('FILE_NOT_USABLE');
    await C$(ada.token, 'post', `/groups/${g}/posts`, { body: 'first', images: [{ fileId: mine }] }).expect(201);
    expect(code(await C$(ada.token, 'post', `/groups/${g}/posts`, { body: 'again', images: [{ fileId: mine }] }))).toBe('PHOTO_USED');
    // Neither text nor photos.
    expect((await C$(ada.token, 'post', `/groups/${g}/posts`, { body: '  ' })).status).toBe(400);
    // Too many.
    const five = [];
    for (let i = 0; i < 5; i++) five.push({ fileId: await upload(ada.token, 'community_image') });
    expect((await C$(ada.token, 'post', `/groups/${g}/posts`, { body: 'x', images: five })).status).toBe(400);
  });

  it('a reply can carry one photo', async () => {
    const g = await group();
    const [ada, bola] = [await member(g), await member(g)];
    const { body } = await C$(ada.token, 'post', `/groups/${g}/posts`, { body: 'Show me your nursery' }).expect(201);
    const pic = await upload(bola.token, 'community_image');
    await C$(bola.token, 'post', `/posts/${body.post.id}/replies`, { images: [{ fileId: pic }] }).expect(201);
    const replies = await C$(ada.token, 'get', `/posts/${body.post.id}/replies`).expect(200);
    expect(replies.body.items[0].images).toHaveLength(1);
  });

  it('switching photos off refuses new ones and hides every photo at once, but moderators still see them', async () => {
    const g = await group();
    const ada = await member(g);
    const pic = await upload(ada.token, 'community_image');
    const { body } = await C$(ada.token, 'post', `/groups/${g}/posts`, { body: 'Bump!', images: [{ fileId: pic }] }).expect(201);
    await flags({ community_photos: false });

    expect((await C$(ada.token, 'get', '/config')).body.photos).toBe(false);
    expect((await C$(ada.token, 'get', `/posts/${body.post.id}`).expect(200)).body.images).toEqual([]);
    const another = await upload(ada.token, 'community_image');
    expect(code(await C$(ada.token, 'post', `/groups/${g}/posts`, { body: 'x', images: [{ fileId: another }] }))).toBe('PHOTOS_OFF');

    const adminId = newId();
    await db.insert(t.admins).values({ id: adminId, name: 'Mod', email: `${adminId}@admin.test`, role: 'support' });
    await db.insert(t.communityStaff).values({ adminId, role: 'moderator' });
    const mod = signAdminAccessToken({ sub: adminId, role: 'support' });
    const seen = await call(mod, 'get', `/admin/community/posts/${body.post.id}`).expect(200);
    expect(seen.body.images).toHaveLength(1);
  });
});

describe('emoji reactions', () => {
  it('one emoji each: set, change, take back; counts for everyone', async () => {
    const g = await group();
    const [ada, bola, chi] = [await member(g), await member(g), await member(g)];
    const { body } = await C$(ada.token, 'post', `/groups/${g}/posts`, { body: 'Baby kicked for the first time!' }).expect(201);
    const id = body.post.id;

    expect((await C$(bola.token, 'put', `/posts/${id}/reaction`, { emoji: 'heart' }).expect(200)).body).toEqual({ counts: { heart: 1 }, total: 1, mine: 'heart' });
    await C$(chi.token, 'put', `/posts/${id}/reaction`, { emoji: 'heart' }).expect(200);
    expect((await C$(bola.token, 'put', `/posts/${id}/reaction`, { emoji: 'celebrate' }).expect(200)).body).toEqual({
      counts: { heart: 1, celebrate: 1 },
      total: 2,
      mine: 'celebrate',
    });
    expect((await C$(ada.token, 'get', `/posts/${id}`).expect(200)).body.reactions).toEqual({ counts: { heart: 1, celebrate: 1 }, total: 2, mine: null });
    expect((await C$(bola.token, 'put', `/posts/${id}/reaction`, { emoji: null }).expect(200)).body).toEqual({ counts: { heart: 1 }, total: 1, mine: null });
    expect((await C$(bola.token, 'put', `/posts/${id}/reaction`, { emoji: 'thumbs' })).status).toBe(400);
  });

  it('works on replies, needs membership, and stops with the switch or the kill switch', async () => {
    const g = await group();
    const [ada, bola] = [await member(g), await member(g)];
    const { body } = await C$(ada.token, 'post', `/groups/${g}/posts`, { body: 'Hello' }).expect(201);
    const reply = await C$(bola.token, 'post', `/posts/${body.post.id}/replies`, { body: 'Hi Ada' }).expect(201);
    await C$(ada.token, 'put', `/replies/${reply.body.reply.id}/reaction`, { emoji: 'hug' }).expect(200);
    expect((await C$(bola.token, 'get', `/posts/${body.post.id}/replies`)).body.items[0].reactions.counts).toEqual({ hug: 1 });

    const outsider = await createUser({ createdAt: new Date(Date.now() - 48 * HOUR) });
    await C$(outsider.token, 'post', '/rules/accept', { version: COMMUNITY_CONFIG.rules.version }).expect(200);
    expect((await C$(outsider.token, 'put', `/posts/${body.post.id}/reaction`, { emoji: 'heart' })).status).toBe(403);

    await flags({ community_kill_switch: true });
    expect(code(await C$(bola.token, 'put', `/posts/${body.post.id}/reaction`, { emoji: 'heart' }))).toBe('POSTING_CLOSED');
    await flags({ community_kill_switch: false, community_reactions: false });
    expect(code(await C$(bola.token, 'put', `/posts/${body.post.id}/reaction`, { emoji: 'heart' }))).toBe('FEATURE_DISABLED');
    expect((await C$(ada.token, 'get', '/config')).body.reactions).toEqual([]);
  });
});

describe('memories', () => {
  const M$ = (token: string, method: Parameters<typeof call>[1], path: string, body?: object) => call(token, method, `/maternal/memories${path}`, body);
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

  beforeEach(async () => {
    await setMaternalFlags({ app: true });
  });

  it('she keeps memories with photos and the week she was in; nobody else can see them', async () => {
    const mum = await createUser();
    await call(mum.token, 'put', '/maternal/pregnancy', { lmpDate: daysAgo(150) }).expect(201);
    const photo = await upload(mum.token, 'memory_photo');
    const made = await M$(mum.token, 'post', '', { title: 'First scan', about: 'baby', note: 'So tiny', happenedOn: daysAgo(10), photoFileIds: [photo] }).expect(201);
    expect(made.body).toMatchObject({ title: 'First scan', about: 'baby', week: 20, isFavourite: false });
    expect(made.body.photos).toHaveLength(1);

    const list = await M$(mum.token, 'get', '').expect(200);
    expect(list.body.items.map((m: { id: string }) => m.id)).toEqual([made.body.id]);

    const other = await createUser();
    expect((await M$(other.token, 'get', `/${made.body.id}`)).status).toBe(404);
    expect((await M$(other.token, 'get', '')).body.items).toEqual([]);
    // Someone else's photo can't be put in her memory.
    expect(code(await M$(other.token, 'post', '', { title: 'Mine', photoFileIds: [photo] }))).toBe('FILE_NOT_USABLE');
  });

  it('edits, favourites and deletes, and never dates the future', async () => {
    const mum = await createUser();
    const [a, b] = [await upload(mum.token, 'memory_photo'), await upload(mum.token, 'memory_photo')];
    const made = await M$(mum.token, 'post', '', { title: 'Bump at 30 weeks', photoFileIds: [a] }).expect(201);
    expect(made.body.week).toBeNull();
    const edited = await M$(mum.token, 'patch', `/${made.body.id}`, { isFavourite: true, photoFileIds: [b] }).expect(200);
    expect(edited.body.isFavourite).toBe(true);
    expect(edited.body.photos.map((p: { id: string }) => p.id)).toEqual([b]);
    expect((await M$(mum.token, 'get', '?favourites=true')).body.items).toHaveLength(1);

    const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    expect(code(await M$(mum.token, 'post', '', { title: 'Soon', happenedOn: tomorrow }))).toBe('FUTURE_DATE');

    await M$(mum.token, 'delete', `/${made.body.id}`).expect(204);
    expect((await M$(mum.token, 'get', '')).body.items).toEqual([]);
  });

  it('the memories switch turns the routes off', async () => {
    const mum = await createUser();
    await setMaternalFlags({ memories: false });
    expect((await M$(mum.token, 'get', '')).status).toBe(404);
    expect((await api().get('/api/v1/maternal/config')).body.memories).toBe(false);
  });
});
