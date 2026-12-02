// Multi-user isolation: each user's data is invisible to every other user.

import { describe, expect, it } from 'vitest';
import { Db } from '../chains/db';
import { loadRiderData, recentChanges, saveChanges } from '../mcp/data';
import { d1Store } from '../strava';
import { blob, BLOB_THRESHOLD, pull, push } from '../sync';
import { OWNER_ID, userIdForEmail } from '../users';
import { fakeD1 } from './fakeD1';

const pushDocs = (db: D1Database, uid: string, docs: unknown[]) =>
  push({ DB: db }, new Request('https://x/api/sync', { method: 'POST', body: JSON.stringify({ docs }) }), uid);
const pullAll = async (db: D1Database, uid: string) =>
  ((await (await pull({ DB: db }, new URL('https://x/api/sync?since=0'), uid)).json()) as { docs: { store: string; id: string; json: string | null }[] }).docs;

describe('multi-user', () => {
  it('sync: users only pull their own docs, and the same id never collides', async () => {
    const db = await fakeD1();
    await pushDocs(db, 'a', [{ store: 'workouts', id: 'w1', updated_at: 1, json: '{"by":"a"}' }]);
    await pushDocs(db, 'b', [{ store: 'workouts', id: 'w1', updated_at: 1, json: '{"by":"b"}' }]);
    expect((await pullAll(db, 'a')).map((d) => d.json)).toEqual(['{"by":"a"}']);
    expect((await pullAll(db, 'b')).map((d) => d.json)).toEqual(['{"by":"b"}']);
    expect(await pullAll(db, 'c')).toEqual([]);
  });

  it('sync: a user cannot read another user’s large record', async () => {
    const db = await fakeD1();
    const big = JSON.stringify({ s: 'x'.repeat(BLOB_THRESHOLD + 10) });
    await pushDocs(db, 'a', [{ store: 'rides', id: 'r1', updated_at: 1, json: big }]);
    const get = (uid: string) => blob({ DB: db }, new URL('https://x/api/blob?store=rides&id=r1'), uid);
    expect(await (await get('a')).text()).toBe(big);
    expect((await get('b')).status).toBe(404);
  });

  it('strava: tokens are stored per user, and one athlete can’t be linked twice', async () => {
    const db = await fakeD1();
    const tok = { access_token: 'A', refresh_token: 'R', expires_at: 1, athlete_name: 'Pat', scope: 's', athlete_id: 42 };
    await d1Store(db, 'a').put(tok);
    expect(await d1Store(db, 'b').get()).toBeNull();
    expect((await d1Store(db, 'a').get())?.athlete_id).toBe(42);
    await expect(d1Store(db, 'b').put(tok)).rejects.toThrow(/UNIQUE/);
    await d1Store(db, 'b').clear();
    expect(await d1Store(db, 'a').get()).not.toBeNull();
  });

  it('connector: rider data and the change log are per user', async () => {
    const db = await fakeD1();
    await pushDocs(db, 'a', [{ store: 'calendar', id: 'c1', updated_at: 1, json: '{"id":"c1","date":"2026-01-01"}' }]);
    await saveChanges(db, 'a', 'tool', 'summary', [{ store: 'calendar', id: 'c2', value: { id: 'c2', date: '2026-01-02' } }]);
    expect((await loadRiderData(db, 'a')).calendar).toHaveLength(2);
    expect((await loadRiderData(db, 'b')).calendar).toHaveLength(0);
    expect(await recentChanges(db, 'a', 10)).toHaveLength(1);
    expect(await recentChanges(db, 'b', 10)).toHaveLength(0);
  });

  it('chain tracker: records and settings are per user', async () => {
    const db = await fakeD1();
    const a = new Db(db, 'a');
    const b = new Db(db, 'b');
    const id = await a.addChain({ name: 'KMC', notes: '', retired: false, start_miles: 0 });
    await a.setSetting('chain_bikes', 'b1');
    expect(await a.exists('chains', 'chain_id', id)).toBe(true);
    expect(await b.exists('chains', 'chain_id', id)).toBe(false);
    expect(await b.chainNameTaken('KMC')).toBe(false);
    expect((await b.settings()).chain_bikes).toBeNull();
    const all = await a.all(null, 'a@x');
    expect(all.chains).toHaveLength(1);
    expect(all.chains[0]).not.toHaveProperty('user_id');
  });

  it('maps allowed Access emails to the owner until per-user sign-in lands', () => {
    const env = { ALLOWED_EMAILS: 'Me@Example.com' };
    expect(userIdForEmail(env, 'me@example.com')).toBe(OWNER_ID);
    expect(userIdForEmail(env, 'someone@else.com')).toBeNull();
  });
});
