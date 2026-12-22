import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

import { closeDatabase, db } from '../../src/db/client.js';
import * as t from '../../src/db/schema/index.js';
import { newId } from '../../src/lib/ids.js';
import { COMMUNITY_CONFIG } from '../../src/modules/community/community.config.js';
import { setCommunityFlags, type CommunityFlags } from '../../src/modules/community/community.flags.js';
import { communityNoticesSettled } from '../../src/modules/community/community.notify.js';
import { setPhoneRequiredForTests } from '../../src/modules/community/community.phone.js';
import { api, auth, createUser, resetDatabase } from '../helpers.js';

/** Saving posts and resharing them. */

const HOUR = 3_600_000;

const flags = (patch: Partial<CommunityFlags>) => db.transaction((tx) => setCommunityFlags(tx, patch));
const C$ = (token: string, method: 'get' | 'post' | 'put' | 'delete', path: string, body?: object) => {
  const req = api()[method](`/api/v1/community${path}`).set(auth(token));
  return body ? req.send(body) : req;
};
const code = (res: { body: { error?: { code?: string }; code?: string } }) => res.body.error?.code ?? res.body.code;

async function group(visibility: 'public' | 'invite_only' = 'public') {
  const id = newId();
  await db.insert(t.communityGroups).values({ id, slug: id.toLowerCase(), kind: 'general', name: `Group ${id.slice(0, 4)}`, visibility });
  return id;
}

async function person() {
  const user = await createUser({ createdAt: new Date(Date.now() - 48 * HOUR), country: 'NG' });
  await C$(user.token, 'post', '/rules/accept', { version: COMMUNITY_CONFIG.rules.version }).expect(200);
  return user;
}

/** Joins directly, so invite-only groups work too. */
async function join(userId: string, groupId: string) {
  await db.insert(t.communityGroupMemberships).values({ id: newId(), groupId, userId, status: 'active', joinedAt: new Date() });
}

async function post(token: string, groupId: string, body: string) {
  const res = await C$(token, 'post', `/groups/${groupId}/posts`, { body }).expect(201);
  return res.body.post.id as string;
}

beforeEach(async () => {
  await resetDatabase();
  setPhoneRequiredForTests(false);
  await flags({ community: true, community_posting: true, community_sharing: true, community_kill_switch: false });
});
afterEach(async () => {
  await communityNoticesSettled();
  setPhoneRequiredForTests(undefined);
});
afterAll(() => closeDatabase());

describe('saving posts', () => {
  it('saves and unsaves; the list shows only hers, newest saved first', async () => {
    const g = await group();
    const [ada, bola] = [await person(), await person()];
    await join(ada.id, g);
    await join(bola.id, g);
    const first = await post(bola.token, g, 'First post');
    const second = await post(bola.token, g, 'Second post');

    expect((await C$(ada.token, 'put', `/posts/${first}/save`, { saved: true }).expect(200)).body).toEqual({ saved: true });
    await C$(ada.token, 'put', `/posts/${second}/save`, { saved: true }).expect(200);
    // Saving twice is fine.
    await C$(ada.token, 'put', `/posts/${second}/save`, { saved: true }).expect(200);

    const saved = await C$(ada.token, 'get', '/me/saved').expect(200);
    expect(saved.body.items.map((p: { id: string }) => p.id)).toEqual([second, first]);
    expect(saved.body.items[0].isSaved).toBe(true);
    expect((await C$(bola.token, 'get', '/me/saved').expect(200)).body.items).toEqual([]);

    const feed = await C$(bola.token, 'get', `/groups/${g}/posts?sort=newest`).expect(200);
    expect(feed.body.items.every((p: { isSaved: boolean }) => !p.isSaved)).toBe(true);

    await C$(ada.token, 'put', `/posts/${first}/save`, { saved: false }).expect(200);
    expect((await C$(ada.token, 'get', '/me/saved').expect(200)).body.items).toHaveLength(1);
  });

  it('drops a saved post she can no longer read, and is off with the switch', async () => {
    const g = await group();
    const [ada, bola] = [await person(), await person()];
    await join(ada.id, g);
    await join(bola.id, g);
    const p = await post(bola.token, g, 'Soon gone');
    await C$(ada.token, 'put', `/posts/${p}/save`, { saved: true }).expect(200);
    await C$(bola.token, 'delete', `/posts/${p}`).expect(204);
    expect((await C$(ada.token, 'get', '/me/saved').expect(200)).body.items).toEqual([]);

    await flags({ community_sharing: false });
    const other = await post(bola.token, g, 'Another');
    expect(code(await C$(ada.token, 'put', `/posts/${other}/save`, { saved: true }).expect(404))).toBe('FEATURE_DISABLED');
  });
});

describe('resharing', () => {
  it('reshares a public post into another group, with her words and the original inside', async () => {
    const [from, to] = [await group(), await group()];
    const [ada, bola] = [await person(), await person()];
    await join(bola.id, from);
    await join(ada.id, from);
    await join(ada.id, to);
    const original = await post(bola.token, from, 'Craving mangoes all day');

    const res = await C$(ada.token, 'post', `/posts/${original}/reshare`, { groupId: to, body: 'Same here!' }).expect(201);
    expect(res.body.post.body).toBe('Same here!');
    expect(res.body.post.groupId).toBe(to);
    expect(res.body.post.shared).toMatchObject({ id: original, body: 'Craving mangoes all day', groupId: from });
    expect(res.body.post.shared.author.displayName).toBeTruthy();

    // A reshare of the reshare shares the original, and needs no words.
    const again = await C$(ada.token, 'post', `/posts/${res.body.post.id}/reshare`, { groupId: from }).expect(201);
    expect(again.body.post.shared.id).toBe(original);

    // Plain posts don't carry a shared post.
    const plain = await C$(ada.token, 'get', `/posts/${original}`).expect(200);
    expect(plain.body.shared).toBeNull();
    expect(plain.body.canReshare).toBe(true);
  });

  it('never moves a post out of an invite-only group', async () => {
    const [secret, open] = [await group('invite_only'), await group()];
    const [ada, bola] = [await person(), await person()];
    for (const g of [secret, open]) {
      await join(ada.id, g);
      await join(bola.id, g);
    }
    const p = await post(bola.token, secret, 'Only for us');
    const view = await C$(ada.token, 'get', `/posts/${p}`).expect(200);
    expect(view.body.canReshare).toBe(false);
    expect(code(await C$(ada.token, 'post', `/posts/${p}/reshare`, { groupId: open }).expect(403))).toBe('NOT_SHAREABLE');
  });

  it('needs her to be in the group she shares into', async () => {
    const [from, elsewhere] = [await group(), await group()];
    const [ada, bola] = [await person(), await person()];
    await join(bola.id, from);
    await join(ada.id, from);
    const p = await post(bola.token, from, 'Hello');
    expect(code(await C$(ada.token, 'post', `/posts/${p}/reshare`, { groupId: elsewhere }).expect(403))).toBe('NOT_A_MEMBER');
  });

  it('shows "no longer available" once the original is removed', async () => {
    const [from, to] = [await group(), await group()];
    const [ada, bola] = [await person(), await person()];
    await join(bola.id, from);
    await join(ada.id, from);
    await join(ada.id, to);
    const original = await post(bola.token, from, 'Going soon');
    const share = await C$(ada.token, 'post', `/posts/${original}/reshare`, { groupId: to, body: 'Look' }).expect(201);
    await C$(bola.token, 'delete', `/posts/${original}`).expect(204);
    const view = await C$(ada.token, 'get', `/posts/${share.body.post.id}`).expect(200);
    expect(view.body.shared).toEqual({ available: false });
    expect(view.body.canReshare).toBe(false);
  });

  it('closes with the sharing switch and with the kill switch', async () => {
    const [from, to] = [await group(), await group()];
    const [ada, bola] = [await person(), await person()];
    await join(bola.id, from);
    await join(ada.id, from);
    await join(ada.id, to);
    const p = await post(bola.token, from, 'Hi');

    await flags({ community_sharing: false });
    expect(code(await C$(ada.token, 'post', `/posts/${p}/reshare`, { groupId: to }).expect(404))).toBe('FEATURE_DISABLED');
    expect((await C$(ada.token, 'get', `/posts/${p}`).expect(200)).body.canReshare).toBe(false);

    await flags({ community_sharing: true, community_kill_switch: true });
    await C$(ada.token, 'post', `/posts/${p}/reshare`, { groupId: to }).expect(403);
  });
});
