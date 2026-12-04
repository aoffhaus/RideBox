// Garmin Connect, held by the Worker: recovery data (sleep, HRV, resting HR,
// Body Battery, stress, training readiness) for the Fitness page, the Claude
// connector and the coach, and uploading finished rides.
//
// Garmin has no public API for personal apps, and its sign-in page fights
// automated logins (bot checks, MFA, TLS fingerprinting), so the Worker never
// sees a Garmin password. The rider signs in once on their own computer with
// garmin-mcp-auth (github.com/Taxuspt/garmin_mcp) or python-garminconnect, and
// pastes the token file it writes into Settings → Garmin. The Worker keeps those
// tokens in D1, refreshes them the way Garmin's mobile app does, and calls the
// same connectapi endpoints the app and those projects use. Tokens never go
// back to the browser.

import { summarizeDay, type GarminDay, type RawGarminDay, type RecoveryResponse } from '../src/garmin/recovery';

export interface GarminTokens {
  di_token: string;
  di_refresh_token: string;
  di_client_id: string;
}

export interface GarminAuth extends GarminTokens {
  display_name: string | null;
  full_name: string | null;
  connected_at: number;
  last_error: string | null;
}

/** Token storage (D1 in production, a stub in tests). */
export interface GarminStore {
  get(): Promise<GarminAuth | null>;
  put(a: GarminAuth): Promise<void>;
  clear(): Promise<void>;
}

export const garminStore = (db: D1Database, uid: string): GarminStore => ({
  get: () =>
    db
      .prepare('SELECT di_token, di_refresh_token, di_client_id, display_name, full_name, connected_at, last_error FROM garmin_auth WHERE user_id = ?')
      .bind(uid)
      .first<GarminAuth>(),
  put: async (a) => {
    await db
      .prepare(
        `INSERT INTO garmin_auth (user_id, di_token, di_refresh_token, di_client_id, display_name, full_name, connected_at, last_error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET di_token = excluded.di_token, di_refresh_token = excluded.di_refresh_token, di_client_id = excluded.di_client_id,
           display_name = excluded.display_name, full_name = excluded.full_name, connected_at = excluded.connected_at, last_error = excluded.last_error`,
      )
      .bind(uid, a.di_token, a.di_refresh_token, a.di_client_id, a.display_name, a.full_name, a.connected_at, a.last_error)
      .run();
  },
  clear: async () => {
    await db.batch([db.prepare('DELETE FROM garmin_auth WHERE user_id = ?').bind(uid), db.prepare('DELETE FROM garmin_daily WHERE user_id = ?').bind(uid)]);
  },
});

// ---------- Garmin's endpoints and the mobile app's identity ----------

const API = 'https://connectapi.garmin.com';
const TOKEN_URL = 'https://diauth.garmin.com/di-oauth2-service/oauth/token';
/** The headers Garmin Connect's Android app sends (as python-garminconnect does). */
const NATIVE_HEADERS: Record<string, string> = {
  'User-Agent': 'GCM-Android-5.23',
  'X-Garmin-User-Agent': 'com.garmin.android.apps.connectmobile/5.23; ; Google/sdk_gphone64_arm64/google; Android/33; Dalvik/2.1.0',
  'X-Garmin-Paired-App-Version': '10861',
  'X-Garmin-Client-Platform': 'Android',
  'X-App-Ver': '10861',
  'X-Lang': 'en',
  'X-GCExperience': 'GC5',
  'Accept-Language': 'en-US,en;q=0.9',
};
/** Refresh this long before the access token expires. */
const REFRESH_EARLY_S = 15 * 60;

export const SETUP_COMMAND = 'uvx --python 3.12 --from git+https://github.com/Taxuspt/garmin_mcp garmin-mcp-auth --token-path ~/.garminconnect-ridebox';

/** A Garmin problem to show the rider. `status` is Garmin's HTTP status (0: network). */
export class GarminError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** the tokens no longer work: the rider has to paste new ones */
    readonly signedOut = false,
  ) {
    super(message);
  }
}

const SIGNED_OUT = 'Garmin no longer accepts RideBox’s sign-in. Sign in again on your computer and paste the new token file in Settings → Garmin.';

function jwtPayload(token: string): Record<string, unknown> | null {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (part.length % 4)) % 4);
    return JSON.parse(atob(b64)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Seconds since epoch when the access token expires, if it says. */
export function tokenExpiry(token: string): number | null {
  const exp = jwtPayload(token)?.exp;
  return typeof exp === 'number' && Number.isFinite(exp) ? exp : null;
}

/**
 * Reads what the rider pasted: the garmin_tokens.json that garmin-mcp-auth and
 * python-garminconnect write ({di_token, di_refresh_token, di_client_id}), or
 * the base64 copy of it (~/.garminconnect_base64).
 */
export function parseTokenFile(text: string): GarminTokens {
  const t = text.trim();
  let data: unknown;
  try {
    data = JSON.parse(t.startsWith('{') ? t : atob(t.replace(/\s+/g, '')));
  } catch {
    throw new GarminError('That isn’t a Garmin token file. Paste the whole contents of garmin_tokens.json.', 400);
  }
  const d = (data ?? {}) as Record<string, unknown>;
  const str = (k: string) => (typeof d[k] === 'string' && (d[k] as string).trim() ? (d[k] as string).trim() : null);
  const di_token = str('di_token');
  const di_refresh_token = str('di_refresh_token');
  if (!di_token || !di_refresh_token) {
    // garth's older oauth1/oauth2 files can't be refreshed this way
    throw new GarminError(
      'This token file is missing di_token / di_refresh_token. It may be from an older garminconnect or garth: sign in again with the command in Settings → Garmin.',
      400,
    );
  }
  const fromJwt = jwtPayload(di_token)?.client_id;
  const di_client_id = str('di_client_id') ?? (typeof fromJwt === 'string' ? fromJwt : null);
  if (!di_client_id) throw new GarminError('The token file has no di_client_id.', 400);
  return { di_token, di_refresh_token, di_client_id };
}

/** Talks to Garmin with one rider's tokens, refreshing (and saving) them as needed. */
export class GarminClient {
  private auth: GarminAuth;
  private refreshing: Promise<void> | null = null;

  constructor(
    auth: GarminAuth,
    private store: GarminStore | null,
    private now: () => number = Date.now,
  ) {
    this.auth = { ...auth };
  }

  get tokens(): GarminAuth {
    return this.auth;
  }

  private async refresh(): Promise<void> {
    this.refreshing ??= (async () => {
      const res = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: {
          ...NATIVE_HEADERS,
          Authorization: `Basic ${btoa(`${this.auth.di_client_id}:`)}`,
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
          'Cache-Control': 'no-cache',
        },
        body: new URLSearchParams({ grant_type: 'refresh_token', client_id: this.auth.di_client_id, refresh_token: this.auth.di_refresh_token }),
      }).catch(() => null);
      if (!res) throw new GarminError('Couldn’t reach Garmin to refresh the sign-in. Try again in a moment.', 0);
      if (!res.ok) {
        // another request may have refreshed (and rotated) the token meanwhile
        const stored = await this.store?.get();
        if (stored && stored.di_refresh_token !== this.auth.di_refresh_token) {
          this.auth = { ...stored };
          return;
        }
        if (res.status === 400 || res.status === 401) throw new GarminError(SIGNED_OUT, res.status, true);
        throw new GarminError(`Garmin refused to refresh the sign-in (${res.status}).${res.status === 403 || res.status === 429 ? ' Garmin may be blocking requests from the server for now.' : ''}`, res.status);
      }
      const j = (await res.json()) as { access_token?: string; refresh_token?: string };
      if (!j.access_token) throw new GarminError('Garmin’s token refresh returned no token.', res.status);
      const cid = jwtPayload(j.access_token)?.client_id;
      this.auth = {
        ...this.auth,
        di_token: j.access_token,
        di_refresh_token: j.refresh_token ?? this.auth.di_refresh_token,
        di_client_id: typeof cid === 'string' ? cid : this.auth.di_client_id,
        last_error: null,
      };
      await this.store?.put(this.auth);
    })().finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  private expiresSoon() {
    const exp = tokenExpiry(this.auth.di_token);
    return exp !== null && this.now() / 1000 > exp - REFRESH_EARLY_S;
  }

  /**
   * Sends a request to connectapi with the bearer token, refreshing it first
   * when it's about to expire and once more on a 401. `body` is rebuilt per
   * attempt (a FormData can't be sent twice). Returns the response for any
   * status but 401.
   */
  private async send(method: string, path: string, opts: { params?: Record<string, string | number>; body?: () => BodyInit; headers?: Record<string, string> } = {}): Promise<Response> {
    if (this.expiresSoon()) await this.refresh();
    const q = opts.params ? `?${new URLSearchParams(Object.entries(opts.params).map(([k, v]) => [k, String(v)]))}` : '';
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(`${API}${path}${q}`, {
        method,
        headers: { ...NATIVE_HEADERS, Authorization: `Bearer ${this.auth.di_token}`, Accept: 'application/json', ...opts.headers },
        body: opts.body?.(),
      }).catch(() => null);
      if (!res) throw new GarminError('Couldn’t reach Garmin Connect. Try again in a moment.', 0);
      if (res.status === 401 && attempt === 0) {
        await this.refresh();
        continue;
      }
      if (res.status === 401) throw new GarminError(SIGNED_OUT, 401, true);
      return res;
    }
  }

  private static failure(res: Response, detail?: string): GarminError {
    const hint = res.status === 429 ? ' Garmin’s request limit was reached; try again later.' : res.status === 403 ? ' Garmin may be blocking requests from the server.' : '';
    return new GarminError(`Garmin Connect answered ${res.status}${detail ? ` (${detail})` : ''}.${hint}`, res.status);
  }

  /** GET a connectapi path. Returns null for "no data" (204, 404). */
  async get(path: string, params?: Record<string, string | number>): Promise<unknown> {
    const res = await this.send('GET', path, { params });
    if (res.status === 204 || res.status === 404) return null;
    if (!res.ok) throw GarminClient.failure(res);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  /**
   * Uploads an activity file, as Garmin Connect's Import Data page does.
   * Resolves with the new activity's id; a file Garmin already has resolves
   * with the existing activity's id and duplicate = true. The id can be
   * missing when Garmin is still processing the file.
   */
  async upload(file: Uint8Array, fileName: string): Promise<{ activityId?: number; duplicate: boolean }> {
    const res = await this.send('POST', '/upload-service/upload', {
      body: () => {
        const form = new FormData();
        form.append('file', new Blob([file], { type: 'application/octet-stream' }), fileName);
        return form;
      },
    });
    const j = (await res.json().catch(() => ({}))) as {
      detailedImportResult?: { successes?: { internalId?: number }[]; failures?: { internalId?: number; messages?: { code?: number; content?: string }[] }[] };
    };
    const r = j.detailedImportResult ?? {};
    const ok = r.successes?.find((x) => x.internalId)?.internalId;
    if (ok) return { activityId: ok, duplicate: false };
    const fail = r.failures?.[0];
    const msg = fail?.messages?.[0];
    // a duplicate: Garmin answers 409 and names the activity it already has
    if (res.status === 409 || msg?.code === 202 || /duplicate/i.test(msg?.content ?? '')) return { activityId: fail?.internalId, duplicate: true };
    if (res.ok) return { duplicate: false };
    throw GarminClient.failure(res, msg?.content);
  }

  /** Changes an activity's fields (activityName, description, …), as Garmin Connect's activity editor does. */
  async updateActivity(activityId: number, fields: Record<string, unknown>): Promise<void> {
    const res = await this.send('PUT', `/activity-service/activity/${activityId}`, {
      body: () => JSON.stringify({ ...fields, activityId }),
      headers: { 'Content-Type': 'application/json' },
    });
    if (!res.ok) throw GarminClient.failure(res);
  }

  /** The profile name Garmin's per-user endpoints are keyed by (looked up once, then saved). */
  async displayName(): Promise<string> {
    if (this.auth.display_name) return this.auth.display_name;
    const p = (await this.get('/userprofile-service/socialProfile')) as { displayName?: string; fullName?: string } | null;
    if (!p?.displayName) throw new GarminError('Garmin didn’t return your profile.', 200);
    this.auth = { ...this.auth, display_name: p.displayName, full_name: p.fullName ?? this.auth.full_name };
    await this.store?.put(this.auth);
    return p.displayName;
  }

  /** One day's recovery data. Pieces Garmin has no data for are left out; a sign-in problem throws. */
  async day(date: string): Promise<GarminDay> {
    const name = encodeURIComponent(await this.displayName());
    const parts = await Promise.allSettled([
      this.get(`/wellness-service/wellness/dailySleepData/${name}`, { date, nonSleepBufferMinutes: 60 }),
      this.get(`/hrv-service/hrv/${date}`),
      this.get(`/usersummary-service/usersummary/daily/${name}`, { calendarDate: date }),
      this.get(`/metrics-service/metrics/trainingreadiness/${date}`),
    ]);
    const failed = parts.filter((p): p is PromiseRejectedResult => p.status === 'rejected').map((p) => p.reason as Error);
    // one endpoint refusing (a feature the watch lacks) leaves that piece out; these stop everything
    const fatal = failed.find((e) => e instanceof GarminError && (e.signedOut || e.status === 429 || e.status === 0));
    if (fatal || failed.length === parts.length) throw fatal ?? failed[0];
    const [sleep, hrv, summary, readiness] = parts.map((p) => (p.status === 'fulfilled' ? p.value : undefined));
    return summarizeDay(date, { sleep, hrv, summary, readiness } satisfies RawGarminDay);
  }
}

// ---------- the daily cache ----------

const DAY_MS = 86_400_000;
const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
export const MAX_RANGE_DAYS = 62;

/**
 * A cached day is final once it was fetched well after the day ended anywhere
 * (36 hours after its UTC start); until then it's refetched when over 30
 * minutes old, since sleep, HRV and readiness arrive when the watch syncs.
 */
export function isFresh(day: string, fetchedAt: number, now: number): boolean {
  if (now - fetchedAt < 30 * 60_000) return true;
  return fetchedAt >= Date.parse(`${day}T00:00:00Z`) + 36 * 3_600_000;
}

/** Recovery data from `from` to `to` (inclusive), from the cache and Garmin. Null when Garmin isn't connected. */
export async function recoveryRange(db: D1Database, uid: string, from: string, to: string, now = Date.now()): Promise<RecoveryResponse | null> {
  const store = garminStore(db, uid);
  const auth = await store.get();
  if (!auth) return null;
  const { results } = await db
    .prepare('SELECT day, json, fetched_at FROM garmin_daily WHERE user_id = ? AND day >= ? AND day <= ?')
    .bind(uid, from, to)
    .all<{ day: string; json: string; fetched_at: number }>();
  const cached = new Map(results.map((r) => [r.day, r]));
  const want: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) want.push(d);
  const stale = want.filter((d) => {
    const c = cached.get(d);
    return !c || !isFresh(d, c.fetched_at, now);
  });

  const days = new Map<string, GarminDay>(results.map((r) => [r.day, JSON.parse(r.json) as GarminDay]));
  let error: string | undefined;
  if (stale.length) {
    const client = new GarminClient(auth, store);
    await client.displayName().catch((e: Error) => (error = e.message));
    // a few at a time: four requests each, and Garmin rate-limits bursts
    for (let i = 0; i < stale.length && !error; i += 4) {
      const batch = stale.slice(i, i + 4);
      const got = await Promise.allSettled(batch.map((d) => client.day(d)));
      const writes: D1PreparedStatement[] = [];
      got.forEach((g, j) => {
        if (g.status === 'fulfilled') {
          days.set(batch[j], g.value);
          writes.push(
            db
              .prepare('INSERT INTO garmin_daily (user_id, day, json, fetched_at) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, day) DO UPDATE SET json = excluded.json, fetched_at = excluded.fetched_at')
              .bind(uid, batch[j], JSON.stringify(g.value), now),
          );
        } else {
          error ??= (g.reason as Error).message;
        }
      });
      if (writes.length) await db.batch(writes);
    }
    const lastError = error ?? null;
    if (lastError !== client.tokens.last_error) await store.put({ ...client.tokens, last_error: lastError });
  }
  return { days: want.filter((d) => days.has(d)).map((d) => days.get(d)!), ...(error ? { error } : {}) };
}

// ---------- /api/garmin/* ----------

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

/** Handles /api/garmin/*. `sub` is the part after /api/garmin/. */
export async function garmin(db: D1Database, req: Request, url: URL, sub: string, uid: string): Promise<Response> {
  const store = garminStore(db, uid);

  if (sub === 'status' && req.method === 'GET') {
    const a = await store.get();
    return json({ connected: !!a, name: a?.full_name || a?.display_name || undefined, connectedAt: a?.connected_at, lastError: a?.last_error ?? undefined, setupCommand: SETUP_COMMAND });
  }

  if (sub === 'connect' && req.method === 'POST') {
    const body = (await req.json().catch(() => null)) as { tokens?: unknown } | null;
    if (typeof body?.tokens !== 'string' || body.tokens.length > 20_000) return json({ error: 'Paste the contents of garmin_tokens.json.' }, 400);
    try {
      const t = parseTokenFile(body.tokens);
      // check the tokens work (and learn whose they are) before keeping them
      const client = new GarminClient({ ...t, display_name: null, full_name: null, connected_at: Date.now(), last_error: null }, null);
      await client.displayName();
      await db.prepare('DELETE FROM garmin_daily WHERE user_id = ?').bind(uid).run();
      await store.put(client.tokens);
      return json({ ok: true, name: client.tokens.full_name || client.tokens.display_name });
    } catch (e) {
      if (e instanceof GarminError) return json({ error: e.signedOut ? 'Garmin didn’t accept these tokens. Sign in again with the command shown and paste the new file.' : e.message }, e.status === 400 ? 400 : 502);
      throw e;
    }
  }

  if (sub === 'disconnect' && req.method === 'POST') {
    await store.clear();
    return json({ ok: true });
  }

  if (sub === 'upload' && req.method === 'POST') {
    // the app sends the ride's .fit as the body; name and description go along in the query
    const auth = await store.get();
    if (!auth) return json({ error: 'Garmin isn’t connected. Connect it in Settings.' }, 409);
    const file = new Uint8Array(await req.arrayBuffer());
    if (!file.length || file.length > 25_000_000) return json({ error: 'No activity file, or it’s too large.' }, 400);
    const fileName = (url.searchParams.get('file') ?? 'ride.fit').replace(/[^\w.-]+/g, '_').slice(0, 120);
    const name = url.searchParams.get('name')?.trim().slice(0, 200);
    const description = url.searchParams.get('description')?.trim().slice(0, 2000);
    const client = new GarminClient(auth, store);
    try {
      const r = await client.upload(file, fileName.endsWith('.fit') ? fileName : `${fileName}.fit`);
      let warning: string | undefined;
      // Garmin names uploads "Virtual Cycling": give it the ride's name (not when it was already there)
      if (r.activityId && !r.duplicate && (name || description)) {
        await client.updateActivity(r.activityId, { ...(name ? { activityName: name } : {}), ...(description ? { description } : {}) }).catch((e: Error) => (warning = `Uploaded, but couldn’t rename it on Garmin: ${e.message}`));
      }
      return json({ ...r, ...(warning ? { warning } : {}) });
    } catch (e) {
      if (e instanceof GarminError) return json({ error: e.message }, 502);
      throw e;
    }
  }

  const rename = /^activity\/(\d{1,15})$/.exec(sub);
  if (rename && req.method === 'PUT') {
    const auth = await store.get();
    if (!auth) return json({ error: 'Garmin isn’t connected.' }, 409);
    const body = (await req.json().catch(() => null)) as { name?: unknown } | null;
    if (typeof body?.name !== 'string' || !body.name.trim()) return json({ error: 'Give a name.' }, 400);
    try {
      await new GarminClient(auth, store).updateActivity(Number(rename[1]), { activityName: body.name.trim().slice(0, 200) });
      return json({ ok: true });
    } catch (e) {
      if (e instanceof GarminError) return json({ error: e.message }, 502);
      throw e;
    }
  }

  if (sub === 'recovery' && req.method === 'GET') {
    const to = url.searchParams.get('to') ?? new Date().toISOString().slice(0, 10);
    const from = url.searchParams.get('from') ?? addDays(to, -13);
    if (!isDay(from) || !isDay(to) || from > to) return json({ error: 'from and to must be dates (YYYY-MM-DD), from ≤ to.' }, 400);
    if (Date.parse(to) - Date.parse(from) >= MAX_RANGE_DAYS * DAY_MS) return json({ error: `At most ${MAX_RANGE_DAYS} days at a time.` }, 400);
    const r = await recoveryRange(db, uid, from, to);
    return r ? json(r) : json({ error: 'Garmin isn’t connected. Connect it in Settings.' }, 409);
  }

  return json({ error: 'Not found' }, 404);
}
