// The app, its API and the connector's sign-in page (everything but the
// connector's OAuth endpoints and /mcp, which worker/index.ts routes first).
//
// Riders sign in with RideBox accounts (worker/auth.ts, Better Auth on D1).
// The app's files and its sign-in screen are public (they hold no data); every
// /api/* call except sign-in itself needs a session and only ever touches the
// signed-in user's rows.

import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { AUTH_BASE, authConfigured, authFor, getUser, type AuthEnv, type User } from './auth';
import { admin, inviteLookup } from './admin';
import { blob, pull, push, type SyncEnv } from './sync';
import { coach, type CoachEnv } from './coach';
import { d1Store, strava, type StravaEnv } from './strava';
import { CHAIN_API, chainTracker } from './chains';
import type { D1Kv } from './oauthKv';
import { authorize } from './mcp/authorize';
import type { McpEnv } from './mcp';

export interface Env extends AuthEnv, SyncEnv, CoachEnv, StravaEnv, McpEnv {
  ASSETS: Fetcher;
  /** set per request: the OAuth library's storage (D1-backed) and helpers */
  OAUTH_KV?: D1Kv;
  OAUTH_PROVIDER?: OAuthHelpers;
}

/**
 * The app's main address. The workers.dev address serves the same app (some
 * networks block new domains), but Strava allows only one callback domain, so
 * connecting Strava happens here. Uploads and imports work on either address.
 */
export const CANONICAL_HOST = 'ridebox.cc';

const STRAVA_CONNECT_ELSEWHERE = `Connect Strava from https://${CANONICAL_HOST} (Strava only allows one address). Once it's connected, uploads work here too.`;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

function page(status: number, title: string, reason: string) {
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>RideBox</title>
<body style="font:16px system-ui;background:#111;color:#eee;display:grid;place-items:center;min-height:90vh;margin:0 16px">
<div><h1>🚴 ${title}</h1><p>${reason}</p></div></body>`;
  return new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

async function api(req: Request, env: Env, url: URL, user: User, ctx: ExecutionContext): Promise<Response> {
  const route = `${req.method} ${url.pathname}`;
  const uid = user.id;
  switch (route) {
    case 'GET /api/me':
      return json({ id: user.id, email: user.email, name: user.name, username: user.username, isAdmin: user.isAdmin });
    case 'GET /api/sync':
      return pull(env, url, uid);
    case 'POST /api/sync':
      return push(env, req, uid);
    case 'GET /api/blob':
      return blob(env, url, uid);
  }
  const m = /^POST \/api\/coach\/(plan|adapt|today)$/.exec(route);
  if (m) return coach(env, req, m[1], ctx, uid);
  if (route === 'GET /api/strava/connect' && url.hostname !== CANONICAL_HOST && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
    return Response.redirect(`${url.origin}/?${new URLSearchParams({ strava: 'error', message: STRAVA_CONNECT_ELSEWHERE })}`, 302);
  }
  if (url.pathname.startsWith('/api/strava/')) return strava(env, req, url, url.pathname.slice('/api/strava/'.length), d1Store(env.DB, uid));
  if (url.pathname.startsWith('/api/admin/')) return admin(env, req, url, url.pathname.slice('/api/admin/'.length), user);
  if (url.pathname === CHAIN_API || url.pathname.startsWith(`${CHAIN_API}/`)) return chainTracker(req, env, url, user.email, uid);
  return json({ error: 'Not found' }, 404);
}

/** The app, its API and the connector's sign-in page. */
export const app = {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const isApi = url.pathname.startsWith('/api/');
    try {
      if (url.pathname === AUTH_BASE || url.pathname.startsWith(`${AUTH_BASE}/`)) {
        if (!authConfigured(env)) return json({ error: 'Sign-in is not set up: add the BETTER_AUTH_SECRET Worker secret.' }, 503);
        return await authFor(env, url.origin).handler(req);
      }
      const invite = /^\/api\/invite\/([\w-]{8,64})$/.exec(url.pathname);
      if (invite && req.method === 'GET') return await inviteLookup(env, invite[1]);

      if (url.pathname === '/authorize') {
        if (!env.OAUTH_PROVIDER) return page(500, 'Couldn’t connect', 'The Claude connector is not set up.');
        const user = await getUser(req, env);
        // sign in first, then come back to the same /authorize request
        if (!user) return Response.redirect(`${url.origin}/?${new URLSearchParams({ login: '1', next: url.pathname + url.search })}`, 302);
        return await authorize(req, env.OAUTH_PROVIDER, user.email, user.id);
      }
      if (isApi) {
        const user = await getUser(req, env);
        if (!user) return json({ error: 'Sign in to RideBox.' }, 401);
        return await api(req, env, url, user, ctx);
      }
    } catch (e) {
      console.error(`${req.method} ${url.pathname}`, e);
      return isApi ? json({ error: 'Server error' }, 500) : page(500, 'Something went wrong', 'Try again in a moment.');
    }
    return env.ASSETS.fetch(req);
  },
};
