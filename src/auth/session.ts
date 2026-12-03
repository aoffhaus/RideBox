// Who is signed in, and keeping each account's local copy apart.
//
// The Worker's /api/me says who the session belongs to. This browser's
// IndexedDB copy is tagged with that user id (meta 'uid'); when a different
// account signs in here, the local copy is wiped and pulled fresh, so riders
// sharing a computer never see each other's data.

import { createAuthClient } from 'better-auth/client';
import { usernameClient } from 'better-auth/client/plugins';
import { db } from '../storage/db';

export const authClient = createAuthClient({ basePath: '/api/auth', plugins: [usernameClient()] });

export interface Me {
  id: string;
  email: string;
  name: string;
  username: string | null;
  isAdmin: boolean;
}

/** The id migration 0006 gave the data from before accounts (worker/users.ts). */
const OWNER_ID = 'owner';

/** Per-browser conveniences that hold account data; cleared with the local copy. */
const ACCOUNT_LOCAL_KEYS = ['ridebox-profile', 'ridebox.chains.data'];

/** The signed-in account, once the app has started (null when not served by the Worker). */
export let currentMe: Me | null = null;
export const setCurrentMe = (me: Me | null) => void (currentMe = me);

export type SessionState = { kind: 'user'; me: Me } | { kind: 'signed-out' } | { kind: 'local' };

/** Asks the Worker who is signed in. 'local': not served by the Worker (dev server, static hosting). */
export async function fetchSession(): Promise<SessionState> {
  try {
    const res = await fetch('/api/me', { headers: { Accept: 'application/json' } });
    if (!(res.headers.get('Content-Type') ?? '').includes('json')) return { kind: 'local' };
    if (res.status === 401) return { kind: 'signed-out' };
    if (!res.ok) return { kind: 'local' };
    return { kind: 'user', me: (await res.json()) as Me };
  } catch {
    return { kind: 'local' };
  }
}

/** Empties every local store (rides, settings, the sync cursor…). */
export async function clearLocalData() {
  const d = await db();
  for (const name of Array.from(d.objectStoreNames)) await d.clear(name);
  for (const k of ACCOUNT_LOCAL_KEYS) {
    try {
      localStorage.removeItem(k);
    } catch {
      /* storage blocked */
    }
  }
}

/**
 * Makes sure this browser's local copy belongs to `me`. A copy from before
 * accounts existed (no tag) is the owner's, so the owner keeps it, including
 * rides that haven't synced yet; anyone else starts from an empty copy.
 */
export async function claimLocalData(me: Me) {
  const d = await db();
  const tagged = (await d.get('meta', 'uid')) as string | undefined;
  if (tagged === me.id) return;
  if (!(tagged === undefined && me.id === OWNER_ID)) await clearLocalData();
  await d.put('meta', me.id, 'uid');
}

/** Signs out after a last push, and leaves nothing of the account in this browser. */
export async function signOut(flush?: () => Promise<void>) {
  try {
    await flush?.();
  } catch {
    /* offline: unsynced changes are lost, which signing out implies */
  }
  await authClient.signOut();
  await clearLocalData();
  location.href = '/';
}
