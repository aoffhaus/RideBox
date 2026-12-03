// Owner-only account management: invites, the user list, password-reset links
// and removing an account with all its data. /api/admin/*
//
// Also the public invite lookup (GET /api/invite/:code) the sign-up screen uses
// to show which email an invite is for.

import { authFor, pendingResetLinks, type AuthEnv, type User } from './auth';
import { linkOrigin } from './site';
import { OWNER_ID, USER_TABLES } from './users';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

const INVITE_DAYS = 14;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function newCode(): string {
  const b = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_');
}

/** GET /api/invite/:code → { email } for a usable invite (no sign-in needed). */
export async function inviteLookup(env: AuthEnv, code: string): Promise<Response> {
  const r = await env.DB.prepare('SELECT email FROM invites WHERE code = ? AND used_by IS NULL AND expires_at > ?').bind(code, Date.now()).first<{ email: string }>();
  return r ? json({ email: r.email }) : json({ error: 'This invite link is invalid, used or expired.' }, 404);
}

/** Deletes an account and every row it owns. */
export async function deleteUser(db: D1Database, id: string) {
  await db.batch([
    db.prepare('DELETE FROM blob_chunks WHERE key IN (SELECT blob FROM docs WHERE user_id = ? AND blob IS NOT NULL)').bind(id),
    ...USER_TABLES.map(([t, c]) => db.prepare(`DELETE FROM ${t} WHERE ${c} = ?`).bind(id)),
    db.prepare('DELETE FROM invites WHERE used_by = ?').bind(id),
    db.prepare('DELETE FROM session WHERE userId = ?').bind(id),
    db.prepare('DELETE FROM account WHERE userId = ?').bind(id),
    db.prepare('DELETE FROM user WHERE id = ?').bind(id),
  ]);
}

/** Handles /api/admin/*. `sub` is the part after /api/admin/. */
export async function admin(env: AuthEnv, req: Request, url: URL, sub: string, user: User): Promise<Response> {
  if (!user.isAdmin) return json({ error: 'Only the owner can do that.' }, 403);
  const method = req.method;

  if (sub === 'invites' && method === 'GET') {
    const { results } = await env.DB.prepare('SELECT code, email, created_at, expires_at, used_by FROM invites ORDER BY created_at DESC').all();
    return json({ invites: results.map((i) => ({ ...i, link: `${linkOrigin(url)}/?invite=${i.code}` })) });
  }
  if (sub === 'invites' && method === 'POST') {
    const body = (await req.json().catch(() => null)) as { email?: unknown } | null;
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!EMAIL.test(email) || email.length > 200) return json({ error: 'Enter a valid email address.' }, 400);
    if (await env.DB.prepare('SELECT 1 FROM user WHERE email = ?').bind(email).first()) return json({ error: 'That email already has an account.' }, 409);
    const code = newCode();
    const now = Date.now();
    await env.DB.prepare('INSERT INTO invites (code, email, created_at, expires_at) VALUES (?, ?, ?, ?)').bind(code, email, now, now + INVITE_DAYS * 86_400_000).run();
    return json({ code, email, link: `${linkOrigin(url)}/?invite=${code}` });
  }
  const inv = /^invites\/([\w-]{8,64})$/.exec(sub);
  if (inv && method === 'DELETE') {
    await env.DB.prepare('DELETE FROM invites WHERE code = ? AND used_by IS NULL').bind(inv[1]).run();
    return json({ ok: true });
  }

  if (sub === 'users' && method === 'GET') {
    const { results } = await env.DB.prepare(
      `SELECT u.id, u.name, u.email, u.username, u.createdAt AS created_at,
         (SELECT group_concat(providerId) FROM account a WHERE a.userId = u.id) AS providers,
         (SELECT athlete_name FROM strava_auth s WHERE s.user_id = u.id) AS strava
       FROM user u ORDER BY u.createdAt`,
    ).all();
    return json({ users: results });
  }
  const reset = /^users\/([\w-]{1,64})\/reset-link$/.exec(sub);
  if (reset && method === 'POST') {
    const target = await env.DB.prepare('SELECT id, email FROM user WHERE id = ?').bind(reset[1]).first<{ id: string; email: string }>();
    if (!target) return json({ error: 'No such user.' }, 404);
    pendingResetLinks.delete(target.id);
    // built on the main address so the link opens there
    await authFor(env, linkOrigin(url)).api.requestPasswordReset({ body: { email: target.email, redirectTo: `${linkOrigin(url)}/` } });
    const link = pendingResetLinks.get(target.id);
    pendingResetLinks.delete(target.id);
    return link ? json({ link }) : json({ error: 'Could not make a reset link.' }, 500);
  }
  const del = /^users\/([\w-]{1,64})$/.exec(sub);
  if (del && method === 'DELETE') {
    if (del[1] === OWNER_ID) return json({ error: 'The owner account can’t be removed.' }, 400);
    await deleteUser(env.DB, del[1]);
    return json({ ok: true });
  }
  return json({ error: 'Not found' }, 404);
}
