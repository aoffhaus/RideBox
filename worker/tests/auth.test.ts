// RideBox accounts: invite-only sign-up, the owner claim, sessions on the API
// and the owner-only admin endpoints. Runs the real Better Auth on the test D1.

import { describe, expect, it, vi } from 'vitest';

// the connector's OAuth library only loads inside the Workers runtime; these tests don't reach it
vi.mock('@cloudflare/workers-oauth-provider', () => ({ AuthorizationError: class extends Error {}, CimdFetchError: class extends Error {} }));
import { hashPassword } from 'better-auth/crypto';
import { app, type Env } from '../app';
import { fakeD1 } from './fakeD1';

const ORIGIN = 'https://ridebox.test';

async function setup() {
  const DB = await fakeD1();
  const env = {
    DB,
    BETTER_AUTH_SECRET: 'test-secret-test-secret-test-secret-0123',
    OWNER_EMAIL: 'Owner@Example.com',
    ASSETS: { fetch: async () => new Response('app') },
  } as unknown as Env;
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const call = (path: string, init: RequestInit & { cookie?: string } = {}) => {
    const headers = new Headers(init.headers);
    headers.set('Origin', ORIGIN);
    if (init.body) headers.set('Content-Type', 'application/json');
    if (init.cookie) headers.set('Cookie', init.cookie);
    return app.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }), env, ctx);
  };
  /** Signs up with a password; returns the session cookie (or the failed response). */
  const signUp = async (email: string, extra: object = {}) => {
    const res = await call('/api/auth/sign-up/email', { method: 'POST', body: JSON.stringify({ email, password: 'correct horse battery', name: email.split('@')[0], ...extra }) });
    const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    return { res, cookie };
  };
  /**
   * The owner as if they had signed in with Google once and then added a password
   * (the owner account can't be created with a password sign-up).
   */
  const ownerSession = async () => {
    await DB.prepare(`INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('owner', 'Owner', 'owner@example.com', 1, 0, 0)`).run();
    await DB.prepare(`INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES ('a1', 'owner', 'credential', 'owner', ?, 0, 0)`)
      .bind(await hashPassword('correct horse battery'))
      .run();
    const res = await call('/api/auth/sign-in/email', { method: 'POST', body: JSON.stringify({ email: 'owner@example.com', password: 'correct horse battery' }) });
    return res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  };
  const me = async (cookie: string) => (await call('/api/me', { cookie })).json() as Promise<{ id: string; email: string; isAdmin: boolean }>;
  return { DB, env, call, signUp, me, ownerSession };
}

describe('accounts', () => {
  it('serves the app shell without a session but refuses the API', async () => {
    const { call } = await setup();
    expect(await (await call('/')).text()).toBe('app');
    expect((await call('/api/me')).status).toBe(401);
    expect((await call('/api/sync?since=0')).status).toBe(401);
  });

  it('the owner email can’t be claimed with a password sign-up', async () => {
    const { signUp } = await setup();
    const { res } = await signUp('owner@example.com');
    expect(res.status).toBe(403);
    expect(await res.text()).toMatch(/Google/);
  });

  it('the owner account (made through Google) is the admin and owns the old data', async () => {
    const { ownerSession, me } = await setup();
    expect(await me(await ownerSession())).toMatchObject({ id: 'owner', email: 'owner@example.com', isAdmin: true });
  });

  it('is invite-only: sign-up needs an unused invite for that email', async () => {
    const { signUp, call, me, ownerSession } = await setup();
    expect((await signUp('stranger@example.com')).res.status).toBe(403);

    const owner = await ownerSession();
    const inv = await call('/api/admin/invites', { method: 'POST', body: JSON.stringify({ email: 'Rider@Example.com' }), cookie: owner });
    const { code, link } = (await inv.json()) as { code: string; link: string };
    // links sent to riders always point at the main address, whichever address the owner is on
    expect(link).toBe(`https://ridebox.cc/?invite=${code}`);
    expect(await (await call(`/api/invite/${code}`)).json()).toEqual({ email: 'rider@example.com' });

    expect((await signUp('someone-else@example.com')).res.status).toBe(403);
    const rider = await signUp('rider@example.com', { username: 'rider1' });
    expect(rider.res.status).toBe(200);
    const r = await me(rider.cookie);
    expect(r.id).not.toBe('owner');
    expect(r.isAdmin).toBe(false);

    // the invite is used up
    expect((await call(`/api/invite/${code}`)).status).toBe(404);

    // username sign-in works
    const signIn = await call('/api/auth/sign-in/username', { method: 'POST', body: JSON.stringify({ username: 'rider1', password: 'correct horse battery' }) });
    expect(signIn.status).toBe(200);
  });

  it('keeps each account’s synced data apart', async () => {
    const { signUp, call, ownerSession } = await setup();
    const owner = await ownerSession();
    const { code } = (await (await call('/api/admin/invites', { method: 'POST', body: JSON.stringify({ email: 'r@example.com' }), cookie: owner })).json()) as { code: string };
    expect(code).toBeTruthy();
    const rider = (await signUp('r@example.com')).cookie;
    await call('/api/sync', { method: 'POST', cookie: owner, body: JSON.stringify({ docs: [{ store: 'workouts', id: 'w', updated_at: 1, json: '{}' }] }) });
    const pull = async (cookie: string) => ((await (await call('/api/sync?since=0', { cookie })).json()) as { docs: unknown[] }).docs.length;
    expect(await pull(owner)).toBe(1);
    expect(await pull(rider)).toBe(0);
  });

  it('admin endpoints are owner-only; removing a user deletes their data and sessions', async () => {
    const { signUp, call, DB, ownerSession } = await setup();
    const owner = await ownerSession();
    await call('/api/admin/invites', { method: 'POST', body: JSON.stringify({ email: 'r@example.com' }), cookie: owner });
    const rider = (await signUp('r@example.com')).cookie;
    expect((await call('/api/admin/users', { cookie: rider })).status).toBe(403);

    await call('/api/sync', { method: 'POST', cookie: rider, body: JSON.stringify({ docs: [{ store: 'workouts', id: 'w', updated_at: 1, json: '{}' }] }) });
    const { users } = (await (await call('/api/admin/users', { cookie: owner })).json()) as { users: { id: string; email: string }[] };
    const id = users.find((u) => u.email === 'r@example.com')!.id;

    const reset = await call(`/api/admin/users/${id}/reset-link`, { method: 'POST', cookie: owner });
    expect(((await reset.json()) as { link: string }).link).toMatch(/^https:\/\/ridebox\.cc\/api\/auth\/reset-password\//);

    expect((await call(`/api/admin/users/owner`, { method: 'DELETE', cookie: owner })).status).toBe(400);
    expect((await call(`/api/admin/users/${id}`, { method: 'DELETE', cookie: owner })).status).toBe(200);
    expect(await DB.prepare('SELECT COUNT(*) AS n FROM docs WHERE user_id = ?').bind(id).first()).toEqual({ n: 0 });
    expect((await call('/api/me', { cookie: rider })).status).toBe(401);
  });

  it('serves the full app on any address, but connects Strava only on ridebox.cc', async () => {
    const { call, ownerSession } = await setup();
    const owner = await ownerSession();
    expect((await call('/api/me', { cookie: owner })).status).toBe(200);
    const res = await call('/api/strava/connect', { cookie: owner });
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get('Location')!);
    expect(loc.origin).toBe(ORIGIN);
    expect(loc.searchParams.get('strava')).toBe('error');
    expect(loc.searchParams.get('message')).toMatch(/ridebox\.cc/);
  });

  it('sends a signed-out connector sign-in to the login screen and back', async () => {
    const { env, call } = await setup();
    (env as { OAUTH_PROVIDER?: unknown }).OAUTH_PROVIDER = {};
    const res = await call('/authorize?client_id=c&state=s');
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get('Location')!);
    expect(loc.searchParams.get('login')).toBe('1');
    expect(loc.searchParams.get('next')).toBe('/authorize?client_id=c&state=s');
  });
});
