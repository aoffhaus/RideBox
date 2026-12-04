import { describe, expect, it } from 'vitest';
import { ArchFollower } from '../src/world/arches';
import { projectGates } from '../src/world/gates';
import { MotionSmoother } from '../src/world/smoother';
import { DEFAULT_RIDER, stepSpeed } from '../src/physics/rider';
import { generateRoute } from '../src/world/route';

/**
 * Ride logic at 10 Hz (like RideSession) at a steady power over hilly terrain,
 * rendering at 60 fps (like WorldView), with the gate projected from power.
 */
function ride(preset: 'rolling' | 'redwoods', watts: number, intervalLen: number) {
  const route = generateRoute(preset, 1);
  const motion = new MotionSmoother(0);
  const follow = new ArchFollower();
  const project = (from: number, speed: number, remaining: number) =>
    projectGates({ route, rider: DEFAULT_RIDER, from, speed, times: [remaining], powerAt: () => watts, maxAhead: 1e6 })[0]!;
  let dist = 0;
  let v = 0;
  // get up to speed first, then start the interval
  for (let i = 0; i < 300; i++) {
    v = stepSpeed(v, watts, route.at(dist).grade, 0.1, DEFAULT_RIDER);
    dist += v * 0.1;
  }
  let remaining = intervalLen;
  let gate = project(dist, v, remaining);
  const firstGate = gate;
  let nextTick = 0.1;
  let last: number | undefined;
  const moves: number[] = [];
  let maxDrift = 0;
  for (let t = 0; t < intervalLen - 0.5; t += 1 / 60) {
    while (t >= nextTick) {
      v = stepSpeed(v, watts, route.at(dist).grade, 0.1, DEFAULT_RIDER);
      dist += v * 0.1;
      remaining -= 0.1;
      gate = project(dist, v, remaining);
      maxDrift = Math.max(maxDrift, Math.abs(gate - firstGate));
      nextTick += 0.1;
    }
    motion.update(1 / 60, dist, v);
    const pos = follow.update(1 / 60, gate)!;
    if (last != null) moves.push(Math.abs(pos - last));
    last = pos;
  }
  return { maxMove: Math.max(...moves), maxDrift };
}

describe('interval gate placement (projected from power over the terrain)', () => {
  it('holds still in the world as you ride up to it over rollers', () => {
    const r = ride('rolling', 230, 180);
    expect(r.maxMove).toBeLessThan(0.05);
    expect(r.maxDrift).toBeLessThan(3);
  });
  it('a 30-minute interval at steady power: the gate barely moves over the whole interval', () => {
    const r = ride('redwoods', 250, 1800);
    expect(r.maxDrift).toBeLessThan(10);
  });
  it('accounts for the terrain: a climb ahead pulls the gate closer than flat-road speed would put it', () => {
    const route = generateRoute('redwoods', 1);
    // find the steepest stretch and project a minute of riding from its foot
    let best = 0;
    let bestGrade = -1;
    for (let d = 0; d < route.length - 600; d += 20) {
      let g = 0;
      for (let k = 0; k < 600; k += 20) g += route.at(d + k).grade;
      if (g > bestGrade) {
        bestGrade = g;
        best = d;
      }
    }
    const v = 9;
    const [gate] = projectGates({ route, rider: DEFAULT_RIDER, from: best, speed: v, times: [60], powerAt: () => 200, maxAhead: 1e6 });
    expect(gate! - best).toBeLessThan(v * 60);
  });
  it('leaves gates beyond the look-ahead undefined', () => {
    const route = generateRoute('rolling', 1);
    const out = projectGates({ route, rider: DEFAULT_RIDER, from: 0, speed: 9, times: [10, 60, 3600], powerAt: () => 220, maxAhead: 2000 });
    expect(out[0]).toBeDefined();
    expect(out[1]).toBeDefined();
    expect(out[2]).toBeUndefined();
  });
});
