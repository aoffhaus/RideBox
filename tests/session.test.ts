import { describe, expect, it } from 'vitest';
import { GATE_HORIZON_LAPS, RideSession } from '../src/app/session';
import { DEFAULT_SETTINGS } from '../src/storage/db';
import { parseText } from '../src/workout/parsers';
import type { Trainer, TrainerSample } from '../src/ble/types';

function fakeTrainer() {
  const t: Trainer & { push(p: number): void } = {
    kind: 'simulated',
    name: 'fake',
    canControl: true,
    onData: undefined as ((s: TrainerSample) => void) | undefined,
    async setTargetPower() {},
    async setGrade() {},
    disconnect() {},
    push(p: number) {
      this.onData?.({ power: p, cadence: 90 });
    },
  };
  return t;
}

describe('mini map projections', () => {
  it('next interval marker = arch position; markers ordered; rider reaches it when interval ends', () => {
    const trainer = fakeTrainer();
    const s = new RideSession({
      trainer,
      settings: DEFAULT_SETTINGS,
      workout: parseText('1m @60%\n30s @120%\n1m @50%'),
      routePreset: 'rolling',
    });
    let checked = 0;
    for (let i = 0; i < 2000; i++) {
      trainer.push(200);
      s.tick(0.1);
      const snap = s.snapshot();
      if (snap.workout && !snap.workout.finished && snap.upcoming.length) {
        expect(snap.upcoming[0].distance).toBeCloseTo(snap.archDistance!, 6);
        expect(snap.upcoming[0].startsIn).toBeCloseTo(snap.workout.remaining, 6);
        for (let k = 1; k < snap.upcoming.length; k++) {
          expect(snap.upcoming[k].distance).toBeGreaterThanOrEqual(snap.upcoming[k - 1].distance);
          expect(snap.upcoming[k].index).toBe(snap.upcoming[k - 1].index + 1);
        }
        if (snap.workout.remaining < 0.15) expect(snap.upcoming[0].distance - snap.distance).toBeLessThan(2);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(1000);
    expect(s.snapshot().workout?.finished).toBe(true);
    expect(s.snapshot().upcoming).toEqual([]);
  });

  it('long intervals on a short loop: gates only appear within the look-ahead, never wrapping onto the rider', () => {
    const trainer = fakeTrainer();
    const s = new RideSession({
      trainer,
      settings: DEFAULT_SETTINGS,
      workout: parseText('30m @90%\n2m @50%\n30m @90%'),
      routePreset: 'redwoods',
    });
    const lap = s.route.length;
    let sawHidden = false;
    let sawGate = false;
    for (let i = 0; i < 64 * 60 * 10; i++) {
      trainer.push(250);
      s.tick(0.1);
      const snap = s.snapshot();
      if (!snap.workout || snap.workout.finished) continue;
      const rd = snap.routeDistance;
      for (const d of [snap.archDistance, snap.nextArchDistance, ...snap.upcoming.map((u) => u.distance)]) {
        if (d != null) expect(d - rd).toBeLessThanOrEqual(lap * GATE_HORIZON_LAPS + 1e-6);
      }
      if (snap.archDistance == null) sawHidden = true;
      else {
        sawGate = true;
        expect(snap.upcoming[0].distance).toBeCloseTo(snap.archDistance, 6);
      }
    }
    expect(sawHidden).toBe(true);
    expect(sawGate).toBe(true);
  });
});
