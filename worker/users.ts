// Who a request belongs to.
//
// Every row in D1 carries a user_id: the id of a RideBox account (the Better
// Auth "user" table, worker/auth.ts). Data from before multi-user support
// belongs to OWNER_ID, which the owner's account takes when it is created.

/** The user id that migration 0006 gave all existing data, and the owner's account id. */
export const OWNER_ID = 'owner';

export async function userExists(db: D1Database, id: string): Promise<boolean> {
  return (await db.prepare('SELECT 1 FROM user WHERE id = ?').bind(id).first()) !== null;
}

export async function userIdByEmail(db: D1Database, email: string): Promise<string | null> {
  const r = await db.prepare('SELECT id FROM user WHERE email = ?').bind(email.toLowerCase()).first<{ id: string }>();
  return r?.id ?? null;
}

/** Every table with per-user rows, and its user column. Used to delete an account's data. */
export const USER_TABLES: [string, string][] = [
  ['docs', 'user_id'],
  ['coach_usage', 'user_id'],
  ['strava_auth', 'user_id'],
  ['garmin_auth', 'user_id'],
  ['garmin_daily', 'user_id'],
  ['ride_cache', 'user_id'],
  ['mcp_changes', 'user_id'],
  ['ct_bikes', 'user_id'],
  ['ct_chains', 'user_id'],
  ['ct_installs', 'user_id'],
  ['ct_lubes', 'user_id'],
  ['ct_quicklinks', 'user_id'],
  ['ct_rides', 'user_id'],
  ['ct_settings', 'user_id'],
  ['ct_meta', 'user_id'],
];
