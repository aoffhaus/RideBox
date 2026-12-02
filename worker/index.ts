// RideBox Worker: serves the app, its private API, and the Claude connector.
//
// The Claude connector's OAuth endpoints and /mcp are called by Claude's
// servers with OAuth tokens (see README → Claude connector); the OAuth provider
// routes those. Everything else, the app and its API behind RideBox sign-in,
// is `app` in worker/app.ts.

import { OAuthProvider } from '@cloudflare/workers-oauth-provider';
import { app, CANONICAL_HOST, type Env } from './app';
import { scheduledChainSync } from './chains';
import { D1Kv, purgeExpiredKv } from './oauthKv';
import { SCOPE, SCOPES_SUPPORTED } from './mcp/authorize';
import { mcpApiHandler } from './mcp';

export type { Env } from './app';

const DAY = 86_400;

// The connector's resource URL has to be absolute, so build one provider per
// origin the Worker is reached on (normally just ridebox.<account>.workers.dev).
const providers = new Map<string, OAuthProvider<Env>>();
function providerFor(origin: string): OAuthProvider<Env> {
  let p = providers.get(origin);
  if (!p) {
    p = new OAuthProvider<Env>({
      apiRoute: '/mcp',
      apiHandler: mcpApiHandler,
      defaultHandler: app,
      authorizeEndpoint: '/authorize',
      tokenEndpoint: '/oauth/token',
      clientRegistrationEndpoint: '/oauth/register',
      scopesSupported: SCOPES_SUPPORTED,
      requiredScopes: [SCOPE],
      resourceMetadata: { resource: `${origin}/mcp`, resource_name: 'RideBox' },
      accessTokenTTL: 3600,
      // stays connected while used at least every 60 days
      refreshTokenTTL: 60 * DAY,
      refreshTokenIdleTTL: 60 * DAY,
      // Claude identifies itself with a Client ID Metadata Document or registers dynamically
      clientIdMetadataDocumentEnabled: true,
    });
    providers.set(origin, p);
  }
  return p;
}

/** Someone opened /mcp in a browser (no token): not an MCP client. */
function isBrowserVisit(req: Request, url: URL) {
  return url.pathname === '/mcp' && req.method === 'GET' && !req.headers.has('Authorization') && (req.headers.get('Accept') ?? '').includes('text/html');
}

/** Explains the endpoint instead of a blank 401, keeping the status and the OAuth challenge header. */
function connectorInfoPage(url: URL, res: Response) {
  const headers = new Headers(res.headers);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>RideBox connector</title>
<body style="font:16px/1.5 system-ui;background:#111;color:#eee;display:grid;place-items:center;min-height:90vh;margin:0 16px">
<div style="max-width:32rem"><h1>🚴 RideBox connector</h1>
<p>This address is for Claude, not for a browser, so there's nothing to see here. It's working.</p>
<p>To connect: in Claude go to <b>Settings → Connectors → Add custom connector</b> and use this URL:</p>
<p><code style="background:#222;padding:4px 8px;border-radius:6px;word-break:break-all">${url.origin}/mcp</code></p>
<p>Then click <b>Connect</b>, sign in, and click <b>Allow</b>.</p></div></body>`;
  return new Response(html, { status: 401, headers });
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    // the old workers.dev address moves to ridebox.cc; the connector's endpoints stay so existing grants keep working
    if (url.hostname.endsWith('.workers.dev') && !/^\/(mcp|oauth\/|\.well-known\/)/.test(url.pathname)) {
      return Response.redirect(`https://${CANONICAL_HOST}${url.pathname}${url.search}`, 301);
    }
    const res = await providerFor(url.origin).fetch(req, { ...env, OAUTH_KV: new D1Kv(env.DB) }, ctx);
    return res.status === 401 && isBrowserVisit(req, url) ? connectorInfoPage(url, res) : res;
  },

  // Cron (wrangler.jsonc): keeps the chain tracker's Strava ride cache fresh and sweeps expired OAuth records.
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(scheduledChainSync(env).catch((e) => console.error('Scheduled chain sync', e)));
    ctx.waitUntil(purgeExpiredKv(env.DB).catch((e) => console.error('OAuth purge', e)));
  },
} satisfies ExportedHandler<Env>;
