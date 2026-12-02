// The app's addresses.

/**
 * The main address. The workers.dev address serves the same app (some networks
 * block new domains), but Strava allows only one callback domain, so connecting
 * Strava happens here, and links sent to riders (invites, password resets) point
 * here so they land where everything works.
 */
export const CANONICAL_HOST = 'ridebox.cc';

const isLocal = (url: URL) => url.hostname === 'localhost' || url.hostname === '127.0.0.1';

/** The origin for links sent to riders: the main address (or localhost while developing). */
export const linkOrigin = (url: URL) => (isLocal(url) ? url.origin : `https://${CANONICAL_HOST}`);

/** True when this request can connect Strava (the main address, or localhost). */
export const canConnectStrava = (url: URL) => isLocal(url) || url.hostname === CANONICAL_HOST;
