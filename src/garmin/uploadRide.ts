// Sends a finished ride to Garmin Connect (through the Worker, which holds the
// Garmin sign-in) and keeps the upload's progress on the ride record, like
// src/strava/uploadRide.ts does for Strava.

import type { RideRecord } from '../app/recorder';
import { rideFileName, rideToFit } from '../export/fit';
import { patchRide } from '../storage/db';
import { description } from '../strava/uploadRide';
import { uploadToGarmin } from './api';

export async function uploadRideToGarmin(ride: RideRecord, onUpdate?: (r: RideRecord) => void): Promise<RideRecord> {
  const set = async (garmin: RideRecord['garmin']) => {
    const saved = await patchRide(ride.id, { garmin });
    ride = saved ?? { ...ride, garmin };
    if (saved) onUpdate?.(saved);
  };
  await set({ status: 'uploading' });
  try {
    // identified as a Garmin Edge so Garmin Connect runs its training load and recovery model on it
    const r = await uploadToGarmin(rideToFit(ride, { garminDevice: true }), { fileName: rideFileName(ride), name: ride.name, description: description(ride) });
    await set({ status: 'done', activityId: r.activityId, ...(r.warning ? { error: r.warning } : {}) });
  } catch (e) {
    await set({ status: 'error', error: (e as Error).message });
  }
  return ride;
}
