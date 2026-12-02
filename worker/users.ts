// Who a request belongs to.
//
// Every row in D1 carries a user_id. Data from before multi-user support
// belongs to OWNER_ID. Until per-user sign-in lands, everyone Cloudflare Access
// lets in (ALLOWED_EMAILS) is treated as the owner, which matches how the app
// behaved before: one shared data set.

import { allowedEmails, type AuthEnv } from './auth';

/** The user id that migration 0006 gave all existing data. */
export const OWNER_ID = 'owner';

/** The user id for a signed-in email, or null if that email has no account. */
export function userIdForEmail(env: AuthEnv, email: string): string | null {
  return allowedEmails(env).includes(email.toLowerCase()) || email === 'dev@localhost' ? OWNER_ID : null;
}
