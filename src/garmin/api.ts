// The app's side of Garmin: everything goes through the Worker (worker/garmin.ts),
// which holds the tokens. Without the Worker (npm run dev, a static copy) Garmin
// isn't available.

import type { RecoveryResponse } from './recovery';

export interface GarminStatus {
  /** false: no Worker here (Garmin needs the private Cloudflare site) */
  available: boolean;
  connected: boolean;
  name?: string;
  connectedAt?: number;
  lastError?: string;
  setupCommand?: string;
}

async function readJson(res: Response): Promise<any> {
  return (res.headers.get('Content-Type') ?? '').includes('json') ? res.json().catch(() => ({})) : {};
}

export async function garminStatus(): Promise<GarminStatus> {
  try {
    const res = await fetch('api/garmin/status');
    if (!res.ok || !(res.headers.get('Content-Type') ?? '').includes('json')) return { available: false, connected: false };
    return { available: true, ...(await res.json()) };
  } catch {
    return { available: false, connected: false };
  }
}

export async function connectGarmin(tokens: string): Promise<string | undefined> {
  const res = await fetch('api/garmin/connect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tokens }) });
  const j = await readJson(res);
  if (!res.ok) throw new Error(j.error ?? `Connecting Garmin failed (${res.status}).`);
  return j.name;
}

export async function disconnectGarmin(): Promise<void> {
  await fetch('api/garmin/disconnect', { method: 'POST' });
}

/** Recovery days from `from` to `to`; null when Garmin isn't connected (or not available here). */
export async function fetchRecovery(from: string, to: string): Promise<RecoveryResponse | null> {
  let res: Response;
  try {
    res = await fetch(`api/garmin/recovery?${new URLSearchParams({ from, to })}`);
  } catch {
    return null;
  }
  if (res.status === 409 || res.status === 404 || !(res.headers.get('Content-Type') ?? '').includes('json')) return null;
  const j = await readJson(res);
  if (!res.ok) return { days: [], error: j.error ?? `Garmin recovery failed (${res.status}).` };
  return j as RecoveryResponse;
}

export interface GarminUploadResult {
  activityId?: number;
  /** Garmin already had this file; activityId is the existing activity */
  duplicate: boolean;
  /** uploaded, but renaming failed */
  warning?: string;
}

/** Sends a .fit to Garmin Connect through the Worker and names the new activity. */
export async function uploadToGarmin(fit: Uint8Array, meta: { fileName: string; name: string; description?: string }): Promise<GarminUploadResult> {
  const q = new URLSearchParams({ file: meta.fileName, name: meta.name, ...(meta.description ? { description: meta.description } : {}) });
  const res = await fetch(`api/garmin/upload?${q}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: fit });
  const j = await readJson(res);
  if (!res.ok) throw new Error(j.error ?? `Garmin upload failed (${res.status}).`);
  return j as GarminUploadResult;
}

/** Renames an activity on Garmin Connect. Returns an error message, or undefined when it worked. */
export async function renameOnGarmin(activityId: number, name: string): Promise<string | undefined> {
  try {
    const res = await fetch(`api/garmin/activity/${activityId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
    if (res.ok) return undefined;
    return (await readJson(res)).error ?? `failed (${res.status})`;
  } catch (e) {
    return (e as Error).message;
  }
}

export const garminActivityUrl = (id: number) => `https://connect.garmin.com/modern/activity/${id}`;
