// Guest profiles: someone else in the house riding on the same trainer.
//
// A guest has their own name and rider settings (FTP, weight, max HR, units…)
// and their own ride history. Their rides go to the 'guest_rides' store, never
// 'rides', so nothing they do touches the owner's fitness, progression levels,
// best efforts, calendar, plan or the Claude connector. The workout library is
// shared (read-only for guests).
//
// The list of profiles syncs (kv 'profiles'); which profile is active is a
// per-browser choice (localStorage), so switching on one computer doesn't
// switch every other browser.

import type { RideRecord } from '../app/recorder';
import { db, deleteOne, getFlag, listAll, putOne, setFlag } from './db';
import { DEFAULT_SETTINGS, uid, type Settings } from './types';

export interface Profile {
  id: string;
  name: string;
  settings: Settings;
  createdAt: number;
}

/** A guest's ride: an ordinary ride record tagged with the profile it belongs to. */
export type GuestRide = RideRecord & { profileId: string };

const PROFILES_KEY = 'profiles';
const ACTIVE_KEY = 'ridebox-profile';

export async function listProfiles(): Promise<Profile[]> {
  const all = ((await getFlag(PROFILES_KEY)) as Profile[] | undefined) ?? [];
  return all.map((p) => ({ ...p, settings: { ...DEFAULT_SETTINGS, ...p.settings } })).sort((a, b) => a.createdAt - b.createdAt);
}
async function saveProfiles(ps: Profile[]) {
  await setFlag(PROFILES_KEY, ps);
}

/** A new guest starts from the defaults, keeping this computer's display choices (units, graphics). */
export function newProfile(name: string, base: Settings): Profile {
  return {
    id: uid(),
    name: name.trim(),
    settings: { ...DEFAULT_SETTINGS, units: base.units, graphics: base.graphics },
    createdAt: Date.now(),
  };
}

export async function upsertProfile(p: Profile): Promise<Profile[]> {
  const all = await listProfiles();
  const next = all.some((x) => x.id === p.id) ? all.map((x) => (x.id === p.id ? p : x)) : [...all, p];
  await saveProfiles(next);
  return next;
}

/** Removes a guest profile and all of their rides. */
export async function removeProfile(id: string): Promise<Profile[]> {
  for (const r of await listGuestRides(id)) await deleteGuestRide(r.id);
  const next = (await listProfiles()).filter((p) => p.id !== id);
  await saveProfiles(next);
  return next;
}

/** The profile this browser is using: '' is the owner. */
export function activeProfileId(): string {
  try {
    return localStorage.getItem(ACTIVE_KEY) ?? '';
  } catch {
    return '';
  }
}
export function setActiveProfileId(id: string) {
  try {
    if (id) localStorage.setItem(ACTIVE_KEY, id);
    else localStorage.removeItem(ACTIVE_KEY);
  } catch {
    /* private mode: the choice lasts until reload */
  }
}

export async function listGuestRides(profileId: string): Promise<GuestRide[]> {
  const all = await listAll<GuestRide>('guest_rides');
  return all.filter((r) => r.profileId === profileId).sort((a, b) => b.startTime - a.startTime);
}
export async function saveGuestRide(profileId: string, r: RideRecord) {
  await putOne<GuestRide>('guest_rides', { ...r, profileId });
}
export async function deleteGuestRide(id: string) {
  await deleteOne('guest_rides', id);
  await (await db()).delete('ride_photos', id);
}
