// Sign-in: RideBox accounts, run by Better Auth inside the Worker on D1.
//
// Riders sign in with Google or with a username (or email) and password.
// RideBox is invite-only: an account can only be created for OWNER_EMAIL or
// for an email the owner has invited (worker/admin.ts). The owner's account
// gets the fixed id OWNER_ID, so it takes over the data that existed before
// multi-user support; it can only be created through Google (a verified email).
//
// Nothing here is tied to a hostname: the auth instance is built per origin
// (ridebox.cc, localhost for `wrangler dev`), so moving domains needs no code change.

import { betterAuth } from 'better-auth';
import { APIError } from 'better-auth/api';
import { username } from 'better-auth/plugins/username';
import { OWNER_ID } from './users';

export interface AuthEnv {
  DB: D1Database;
  /** signs session cookies and tokens (random, 32+ bytes) */
  BETTER_AUTH_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** the owner's email: signing up with it claims the existing data */
  OWNER_EMAIL?: string;
  /** "1" in .dev.vars only: on localhost, every request is the owner */
  DEV_NO_AUTH?: string;
}

export interface User {
  id: string;
  email: string;
  name: string;
  username: string | null;
  isAdmin: boolean;
}

export const AUTH_BASE = '/api/auth';
const DAY = 86_400;

const ownerEmail = (env: AuthEnv) => env.OWNER_EMAIL?.trim().toLowerCase() || null;
const isLocal = (url: URL) => url.hostname === 'localhost' || url.hostname === '127.0.0.1';

/** The unused, unexpired invite for an email, if any. */
export async function inviteFor(db: D1Database, email: string, now = Date.now()) {
  return db
    .prepare('SELECT code FROM invites WHERE email = ? AND used_by IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1')
    .bind(email.toLowerCase(), now)
    .first<{ code: string }>();
}

/**
 * Password-reset links waiting for the admin endpoint to hand them over
 * (there is no email sender yet). Keyed by user id; lives for one request.
 */
export const pendingResetLinks = new Map<string, string>();

function build(env: AuthEnv, origin: string) {
  const google = env.GOOGLE_CLIENT_ID?.trim() && env.GOOGLE_CLIENT_SECRET?.trim();
  return betterAuth({
    appName: 'RideBox',
    baseURL: origin,
    basePath: AUTH_BASE,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [origin],
    database: env.DB,
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        pendingResetLinks.set(user.id, url);
      },
    },
    socialProviders: google ? { google: { clientId: env.GOOGLE_CLIENT_ID!.trim(), clientSecret: env.GOOGLE_CLIENT_SECRET!.trim(), prompt: 'select_account' } } : {},
    account: {
      // Google and a password with the same (Google-verified) email reach one account
      accountLinking: { enabled: true, trustedProviders: ['google'] },
    },
    session: { expiresIn: 60 * DAY, updateAge: DAY },
    rateLimit: { enabled: true, storage: 'database', window: 60, max: 100, customRules: { '/sign-in/*': { window: 60, max: 10 }, '/sign-up/*': { window: 60, max: 5 } } },
    plugins: [username({ minUsernameLength: 3, maxUsernameLength: 30 })],
    databaseHooks: {
      user: {
        create: {
          before: async (user, ctx) => {
            const email = user.email.toLowerCase();
            if (email === ownerEmail(env)) {
              // Only Google proves the email is really the owner's: a password sign-up
              // with it would let anyone who knows the address take over the owner's data.
              if (!user.emailVerified || ctx?.path?.startsWith('/sign-up')) {
                throw new APIError('FORBIDDEN', { message: 'The owner account is created by signing in with Google. You can add a password afterwards.' });
              }
              const taken = await env.DB.prepare('SELECT 1 FROM user WHERE id = ?').bind(OWNER_ID).first();
              if (!taken) return { data: { ...user, email, id: OWNER_ID } };
            }
            if (!(await inviteFor(env.DB, email))) {
              throw new APIError('FORBIDDEN', { message: 'RideBox is invite-only. Ask for an invite link to create an account.' });
            }
            return { data: { ...user, email } };
          },
          after: async (user) => {
            const invite = await inviteFor(env.DB, user.email);
            if (invite) await env.DB.prepare('UPDATE invites SET used_by = ? WHERE code = ?').bind(user.id, invite.code).run();
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof build>;

const instances = new Map<string, { key: unknown[]; auth: Auth }>();

/** The auth instance for an origin, rebuilt when the database or a setting changes. */
export function authFor(env: AuthEnv, origin: string): Auth {
  const key = [env.DB, env.BETTER_AUTH_SECRET, env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET, env.OWNER_EMAIL];
  const hit = instances.get(origin);
  if (hit && hit.key.every((v, i) => v === key[i])) return hit.auth;
  const auth = build(env, origin);
  instances.set(origin, { key, auth });
  return auth;
}

/** True when sign-in can work: fail closed without a secret. */
export const authConfigured = (env: AuthEnv) => !!env.BETTER_AUTH_SECRET?.trim();

/** The signed-in user for a request, or null. */
export async function getUser(req: Request, env: AuthEnv): Promise<User | null> {
  const url = new URL(req.url);
  if (env.DEV_NO_AUTH === '1' && isLocal(url)) {
    return { id: OWNER_ID, email: ownerEmail(env) ?? 'dev@localhost', name: 'Dev', username: null, isAdmin: true };
  }
  if (!authConfigured(env)) return null;
  const s = await authFor(env, url.origin).api.getSession({ headers: req.headers });
  if (!s) return null;
  const u = s.user as typeof s.user & { username?: string | null };
  return { id: u.id, email: u.email, name: u.name, username: u.username ?? null, isAdmin: u.id === OWNER_ID };
}
