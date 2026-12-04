import { afterEach, describe, expect, it, vi } from 'vitest';
import { GarminClient, garmin, garminStore, isFresh, parseTokenFile, recoveryRange, tokenExpiry, type GarminAuth } from '../garmin';
import { forClaude, hrvVsBaseline, summarizeDay } from '../../src/garmin/recovery';
import { buildUserMessage } from '../coach';
import { TOOLS, type ToolCtx } from '../mcp/tools';
import { fakeD1 } from './fakeD1';

const b64url = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const jwt = (payload: Record<string, unknown>) => `${b64url({ alg: 'RS256' })}.${b64url(payload)}.sig`;
const FAR = 4e9;
const auth = (over: Partial<GarminAuth> = {}): GarminAuth => ({
  di_token: jwt({ exp: FAR, client_id: 'GARMIN_CONNECT_MOBILE_ANDROID_DI_2025Q2' }),
  di_refresh_token: 'R1',
  di_client_id: 'GARMIN_CONNECT_MOBILE_ANDROID_DI_2025Q2',
  display_name: 'pat123',
  full_name: 'Pat Q',
  connected_at: 1,
  last_error: null,
  ...over,
});
const memStore = (init: GarminAuth | null) => {
  const s = { v: init, get: async () => s.v, put: async (a: GarminAuth) => void (s.v = a), clear: async () => void (s.v = null) };
  return s;
};
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

// what Garmin's endpoints answer for one day, trimmed to the fields RideBox reads
const RAW = {
  sleep: { dailySleepDTO: { sleepTimeSeconds: 27000, deepSleepSeconds: 5400, lightSleepSeconds: 14400, remSleepSeconds: 6000, awakeSleepSeconds: 1200, awakeCount: 2, sleepScores: { overall: { value: 82, qualifierKey: 'GOOD' } } }, restingHeartRate: 47 },
  hrv: { hrvSummary: { lastNightAvg: 58, weeklyAvg: 61, status: 'BALANCED', feedbackPhrase: 'HRV_BALANCED_2', baseline: { balancedLow: 55, balancedUpper: 70 } } },
  summary: { restingHeartRate: 46, averageStressLevel: 28, bodyBatteryHighestValue: 90, bodyBatteryLowestValue: 22, bodyBatteryChargedValue: 60, bodyBatteryDrainedValue: 55, bodyBatteryAtWakeTime: 85, totalSteps: 9000 },
  readiness: [
    { score: 50, level: 'MODERATE', inputContext: 'UPDATE_REALTIME_VARIABLES', timestampLocal: '2026-12-03T15:00:00.0' },
    { score: 72, level: 'HIGH', feedbackShort: 'WELL_RECOVERED', inputContext: 'AFTER_WAKEUP_RESET', timestampLocal: '2026-12-03T07:00:00.0', recoveryTime: 300 },
  ],
};

/** A fetch stand-in for Garmin: answers by URL and records every call. */
function garminFetch(handler: (url: URL, init: RequestInit) => Response | Promise<Response>) {
  const calls: [URL, RequestInit][] = [];
  const f = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    calls.push([url, init]);
    return handler(url, init);
  });
  vi.stubGlobal('fetch', f);
  return calls;
}
const dayHandler = (url: URL) => {
  if (url.pathname.startsWith('/wellness-service/wellness/dailySleepData/')) return ok(RAW.sleep);
  if (url.pathname.startsWith('/hrv-service/hrv/')) return ok(RAW.hrv);
  if (url.pathname.startsWith('/usersummary-service/')) return ok(RAW.summary);
  if (url.pathname.startsWith('/metrics-service/metrics/trainingreadiness/')) return ok(RAW.readiness);
  if (url.pathname === '/userprofile-service/socialProfile') return ok({ displayName: 'pat123', fullName: 'Pat Q' });
  return new Response(null, { status: 404 });
};

afterEach(() => vi.unstubAllGlobals());

describe('Garmin token file', () => {
  const file = { di_token: jwt({ exp: FAR, client_id: 'CID' }), di_refresh_token: 'R', di_client_id: 'CID' };

  it('reads garmin_tokens.json and its base64 copy', () => {
    expect(parseTokenFile(JSON.stringify(file))).toEqual(file);
    expect(parseTokenFile(`  ${btoa(JSON.stringify(file))}\n`)).toEqual(file);
  });

  it('takes the client id from the token when the file leaves it out', () => {
    expect(parseTokenFile(JSON.stringify({ di_token: file.di_token, di_refresh_token: 'R' })).di_client_id).toBe('CID');
  });

  it('explains files it cannot use', () => {
    expect(() => parseTokenFile('hello')).toThrow(/isn’t a Garmin token file/);
    expect(() => parseTokenFile(JSON.stringify({ oauth_token: 'x' }))).toThrow(/di_token/);
  });

  it('reads the expiry from the token', () => {
    expect(tokenExpiry(jwt({ exp: 123 }))).toBe(123);
    expect(tokenExpiry('nope')).toBeNull();
  });
});

describe('Garmin client', () => {
  it('sends the mobile app headers with the bearer token', async () => {
    const calls = garminFetch(() => ok({ a: 1 }));
    const c = new GarminClient(auth(), null);
    expect(await c.get('/hrv-service/hrv/2026-12-03')).toEqual({ a: 1 });
    const h = calls[0][1].headers as Record<string, string>;
    expect(calls[0][0].origin).toBe('https://connectapi.garmin.com');
    expect(h.Authorization).toBe(`Bearer ${auth().di_token}`);
    expect(h['X-Garmin-Client-Platform']).toBe('Android');
  });

  it('refreshes an expiring token first, and saves the rotated refresh token', async () => {
    const fresh = jwt({ exp: FAR, client_id: 'NEWCID' });
    const calls = garminFetch((url) => (url.hostname === 'diauth.garmin.com' ? ok({ access_token: fresh, refresh_token: 'R2' }) : ok({})));
    const store = memStore(null);
    const c = new GarminClient(auth({ di_token: jwt({ exp: 1000, client_id: 'X' }) }), store, () => 1000 * 1000);
    await c.get('/x');
    const [tokenUrl, tokenInit] = calls[0];
    expect(tokenUrl.href).toBe('https://diauth.garmin.com/di-oauth2-service/oauth/token');
    expect((tokenInit.headers as Record<string, string>).Authorization).toBe(`Basic ${btoa('GARMIN_CONNECT_MOBILE_ANDROID_DI_2025Q2:')}`);
    const body = tokenInit.body as URLSearchParams;
    expect(body.get('grant_type')).toBe('refresh_token');
    expect(body.get('refresh_token')).toBe('R1');
    expect((calls[1][1].headers as Record<string, string>).Authorization).toBe(`Bearer ${fresh}`);
    expect(store.v).toMatchObject({ di_token: fresh, di_refresh_token: 'R2', di_client_id: 'NEWCID' });
  });

  it('refreshes once on a 401, then reports a dead sign-in', async () => {
    garminFetch((url) => (url.hostname === 'diauth.garmin.com' ? new Response('{}', { status: 400 }) : new Response(null, { status: 401 })));
    const c = new GarminClient(auth(), memStore(auth()));
    await expect(c.get('/x')).rejects.toMatchObject({ signedOut: true });
  });

  it('treats 204 and 404 as no data', async () => {
    garminFetch((url) => new Response(null, { status: url.pathname === '/a' ? 204 : 404 }));
    const c = new GarminClient(auth(), null);
    expect(await c.get('/a')).toBeNull();
    expect(await c.get('/b')).toBeNull();
  });

  it('fetches a day and leaves out what the watch does not record', async () => {
    garminFetch((url) => (url.pathname.startsWith('/metrics-service/') ? new Response(null, { status: 403 }) : dayHandler(url)));
    const d = await new GarminClient(auth(), null).day('2026-12-03');
    expect(d.sleep?.score).toBe(82);
    expect(d.readiness).toBeUndefined();
  });
});

describe('recovery summary', () => {
  it('boils a day down to the numbers RideBox uses', () => {
    const d = summarizeDay('2026-12-03', RAW);
    expect(d).toMatchObject({
      date: '2026-12-03',
      sleep: { score: 82, quality: 'GOOD', seconds: 27000, deepSeconds: 5400, awakeCount: 2 },
      hrv: { lastNight: 58, weeklyAvg: 61, baselineLow: 55, baselineHigh: 70, status: 'BALANCED' },
      restingHr: 46,
      bodyBattery: { high: 90, low: 22, atWake: 85 },
      stressAvg: 28,
      // the morning snapshot, not the later one
      readiness: { score: 72, level: 'HIGH', feedback: 'well recovered', recoveryHours: 5 },
      steps: 9000,
    });
  });

  it('copes with nulls and missing sections', () => {
    const d = summarizeDay('2026-12-03', { sleep: { dailySleepDTO: { sleepScores: null } }, hrv: null, summary: { averageStressLevel: -1 }, readiness: [] });
    expect(d).toEqual({ date: '2026-12-03' });
  });

  it('compares HRV with the baseline and writes compact rows for Claude', () => {
    const d = summarizeDay('2026-12-03', RAW);
    expect(hrvVsBaseline(d.hrv)).toBe('within');
    expect(hrvVsBaseline({ lastNight: 40, baselineLow: 55, baselineHigh: 70 })).toBe('below');
    expect(forClaude([d, { date: '2026-12-04' }])).toEqual([
      expect.objectContaining({ date: '2026-12-03', sleep_score: 82, sleep_hours: 7.5, hrv_ms: 58, hrv_baseline_ms: '55-70', training_readiness: 72, readiness_level: 'high' }),
    ]);
  });
});

describe('recovery cache', () => {
  it('keeps finished days and refetches recent ones', () => {
    const day = '2026-12-03';
    const start = Date.parse(`${day}T00:00:00Z`);
    expect(isFresh(day, start + 40 * 3_600_000, start + 100 * 86_400_000)).toBe(true);
    expect(isFresh(day, start + 10 * 3_600_000, start + 11 * 3_600_000)).toBe(false);
    expect(isFresh(day, start + 10 * 3_600_000, start + 10 * 3_600_000 + 60_000)).toBe(true);
  });

  it('fetches missing days from Garmin once, then serves them from D1', async () => {
    const db = await fakeD1();
    await garminStore(db, 'u1').put(auth());
    const calls = garminFetch(dayHandler);
    const now = Date.parse('2026-12-10T12:00:00Z');
    const r = await recoveryRange(db, 'u1', '2026-12-01', '2026-12-03', now);
    expect(r?.days.map((d) => d.date)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03']);
    expect(r?.error).toBeUndefined();
    expect(calls).toHaveLength(12);
    const again = await recoveryRange(db, 'u1', '2026-12-01', '2026-12-03', now + 3_600_000);
    expect(again?.days).toHaveLength(3);
    expect(calls).toHaveLength(12);
    // another user sees nothing
    expect(await recoveryRange(db, 'u2', '2026-12-01', '2026-12-03', now)).toBeNull();
  });

  it('returns cached days and the error when Garmin is unreachable', async () => {
    const db = await fakeD1();
    await garminStore(db, 'u1').put(auth());
    garminFetch(dayHandler);
    const now = Date.parse('2026-12-10T12:00:00Z');
    await recoveryRange(db, 'u1', '2026-12-01', '2026-12-01', now);
    garminFetch(() => {
      throw new Error('offline');
    });
    const r = await recoveryRange(db, 'u1', '2026-12-01', '2026-12-02', now);
    expect(r?.days.map((d) => d.date)).toEqual(['2026-12-01']);
    expect(r?.error).toMatch(/Couldn’t reach Garmin/);
    expect((await garminStore(db, 'u1').get())?.last_error).toMatch(/Couldn’t reach Garmin/);
  });
});

describe('/api/garmin', () => {
  const call = async (db: D1Database, path: string, init: RequestInit = {}, uid = 'u1') => {
    const url = new URL(`https://ride.example/api/garmin/${path}`);
    const res = await garmin(db, new Request(url, init), url, path.split('?')[0], uid);
    return { status: res.status, body: (await res.json()) as any };
  };
  const post = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  it('connects with a pasted token file after checking it with Garmin, and never returns tokens', async () => {
    const db = await fakeD1();
    garminFetch(dayHandler);
    const tokens = JSON.stringify({ di_token: auth().di_token, di_refresh_token: 'SECRET_REFRESH', di_client_id: 'CID' });
    expect(await call(db, 'connect', post({ tokens }))).toEqual({ status: 200, body: { ok: true, name: 'Pat Q' } });
    const st = await call(db, 'status');
    expect(st.body).toMatchObject({ connected: true, name: 'Pat Q' });
    expect(JSON.stringify(st.body)).not.toContain('SECRET_REFRESH');
    expect((await call(db, 'status', {}, 'u2')).body.connected).toBe(false);
  });

  it('refuses tokens Garmin rejects', async () => {
    const db = await fakeD1();
    garminFetch((url) => (url.hostname === 'diauth.garmin.com' ? new Response('{}', { status: 401 }) : new Response(null, { status: 401 })));
    const r = await call(db, 'connect', post({ tokens: JSON.stringify({ di_token: auth().di_token, di_refresh_token: 'R', di_client_id: 'C' }) }));
    expect(r.status).toBe(502);
    expect(r.body.error).toMatch(/didn’t accept/);
    expect((await call(db, 'status')).body.connected).toBe(false);
  });

  it('serves recovery, checks the range, and forgets everything on disconnect', async () => {
    const db = await fakeD1();
    expect((await call(db, 'recovery?from=2026-12-01&to=2026-12-02')).status).toBe(409);
    await garminStore(db, 'u1').put(auth());
    garminFetch(dayHandler);
    const r = await call(db, 'recovery?from=2026-12-01&to=2026-12-02');
    expect(r.body.days).toHaveLength(2);
    expect((await call(db, 'recovery?from=2026-12-05&to=2026-12-01')).status).toBe(400);
    expect((await call(db, 'recovery?from=2026-01-01&to=2026-12-01')).status).toBe(400);
    await call(db, 'disconnect', { method: 'POST' });
    expect((await call(db, 'status')).body.connected).toBe(false);
    expect((await db.prepare('SELECT COUNT(*) AS n FROM garmin_daily').first<{ n: number }>())?.n).toBe(0);
  });
});

describe('Garmin in the coach and the connector', () => {
  it('adds recovery to the coach message only when there is some', () => {
    const req = { kind: 'today', context: { today: '2026-12-03' }, input: { minutes: 60, feel: 3 } } as never;
    expect(buildUserMessage(req)).not.toContain('Garmin');
    expect(buildUserMessage(req, forClaude([summarizeDay('2026-12-03', RAW)]))).toContain('"training_readiness":72');
  });

  it('get_recovery explains when Garmin is not connected, and returns days when it is', async () => {
    const db = await fakeD1();
    const tool = TOOLS.find((t) => t.name === 'get_recovery')!;
    const ctx = (uid: string): ToolCtx => ({ db, uid, data: async () => ({ today: '2026-12-03' }) as never });
    expect(await tool.run({}, ctx('u1'))).toMatchObject({ connected: false });
    await garminStore(db, 'u1').put(auth());
    garminFetch(dayHandler);
    const r = (await tool.run({ from: '2026-12-02', to: '2026-12-03' }, ctx('u1'))) as { days: { date: string; hrv_vs_baseline: string }[] };
    expect(r.days.map((d) => d.date)).toEqual(['2026-12-02', '2026-12-03']);
    expect(r.days[0].hrv_vs_baseline).toBe('within');
    await expect(tool.run({ from: '2026-01-01', to: '2026-12-03' }, ctx('u1'))).rejects.toThrow(/At most/);
  });
});

describe('uploading rides to Garmin', () => {
  const upload = async (db: D1Database, query = 'file=RideBox_ride.fit&name=Sweet%20Spot%203x12&description=Ridden%20on%20RideBox') => {
    const url = new URL(`https://ride.example/api/garmin/upload?${query}`);
    const res = await garmin(db, new Request(url, { method: 'POST', body: new Uint8Array([1, 2, 3, 4]) }), url, 'upload', 'u1');
    return { status: res.status, body: (await res.json()) as any };
  };
  const connected = async () => {
    const db = await fakeD1();
    await garminStore(db, 'u1').put(auth());
    return db;
  };

  it('uploads the .fit as Import Data does, then names the activity', async () => {
    const db = await connected();
    let sent: FormData | undefined;
    let renamed: unknown;
    const calls = garminFetch(async (url, init) => {
      if (url.pathname === '/upload-service/upload') {
        sent = init.body as FormData;
        return new Response(JSON.stringify({ detailedImportResult: { successes: [{ internalId: 987 }], failures: [] } }), { status: 201 });
      }
      if (url.pathname === '/activity-service/activity/987' && init.method === 'PUT') {
        renamed = JSON.parse(init.body as string);
        return new Response(null, { status: 204 });
      }
      return new Response(null, { status: 404 });
    });
    expect(await upload(db)).toEqual({ status: 200, body: { activityId: 987, duplicate: false } });
    const file = sent?.get('file') as File;
    expect(file.name).toBe('RideBox_ride.fit');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect((calls[0][1].headers as Record<string, string>).Authorization).toMatch(/^Bearer /);
    expect(renamed).toEqual({ activityName: 'Sweet Spot 3x12', description: 'Ridden on RideBox', activityId: 987 });
  });

  it('links the activity Garmin already has instead of failing on a duplicate', async () => {
    const db = await connected();
    const calls = garminFetch(() => new Response(JSON.stringify({ detailedImportResult: { successes: [], failures: [{ internalId: 555, messages: [{ code: 202, content: 'Duplicate Activity.' }] }] } }), { status: 409 }));
    expect(await upload(db)).toEqual({ status: 200, body: { activityId: 555, duplicate: true } });
    // the existing activity keeps its name
    expect(calls).toHaveLength(1);
  });

  it('keeps the upload when renaming fails, and reports Garmin errors', async () => {
    const db = await connected();
    garminFetch((url) =>
      url.pathname === '/upload-service/upload' ? new Response(JSON.stringify({ detailedImportResult: { successes: [{ internalId: 1 }] } }), { status: 201 }) : new Response(null, { status: 500 }),
    );
    const r = await upload(db);
    expect(r.body).toMatchObject({ activityId: 1, duplicate: false });
    expect(r.body.warning).toMatch(/couldn’t rename/);

    garminFetch(() => new Response(JSON.stringify({ detailedImportResult: { failures: [{ messages: [{ code: 100, content: 'Invalid file.' }] }] } }), { status: 400 }));
    const bad = await upload(db);
    expect(bad.status).toBe(502);
    expect(bad.body.error).toMatch(/400 \(Invalid file\.\)/);
  });

  it('refuses when Garmin is not connected, and renames activities on request', async () => {
    const db = await fakeD1();
    expect((await upload(db)).status).toBe(409);
    await garminStore(db, 'u1').put(auth());
    let body: unknown;
    garminFetch(async (_url, init) => {
      body = JSON.parse(init.body as string);
      return new Response(null, { status: 204 });
    });
    const url = new URL('https://ride.example/api/garmin/activity/42');
    const res = await garmin(db, new Request(url, { method: 'PUT', body: JSON.stringify({ name: ' New name ' }) }), url, 'activity/42', 'u1');
    expect(res.status).toBe(200);
    expect(body).toEqual({ activityName: 'New name', activityId: 42 });
  });
});
