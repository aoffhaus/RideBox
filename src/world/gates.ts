// Where the interval gates go. Instead of guessing from your current speed (which
// swings with every climb and descent), ride the road ahead in the physics model at
// the power you'll be holding: the interval's ERG target, or your recent average when
// the power is yours to choose. Climbs ahead slow the projected ride and descents
// speed it up, so a gate sits where you'll really be when its interval ends, and it
// stays put in the world as you ride up to it.
import { stepSpeed, type RiderParams } from '../physics/rider';
import type { Route } from './route';

export interface GateProjectionInput {
  route: Route;
  rider: RiderParams;
  /** route distance (m) you're at now */
  from: number;
  /** your speed now (m/s): the projection starts from it, inertia and all */
  speed: number;
  /** seconds from now of each gate, ascending */
  times: number[];
  /** power (W) you'll be riding at `t` seconds from now */
  powerAt: (t: number) => number;
  /** stop projecting this far (m) ahead of `from`; gates beyond it come back undefined */
  maxAhead: number;
  /** simulation step (s) */
  step?: number;
}

/** Projected route distance of each gate, or undefined for gates beyond `maxAhead`. */
export function projectGates(o: GateProjectionInput): (number | undefined)[] {
  const step = o.step ?? 0.5;
  const limit = o.from + o.maxAhead;
  const out: (number | undefined)[] = [];
  let t = 0;
  let d = o.from;
  let v = o.speed;
  for (const T of o.times) {
    while (t < T - 1e-9 && d <= limit) {
      const h = Math.min(step, T - t);
      v = stepSpeed(v, o.powerAt(t + h / 2), o.route.at(d).grade, h, o.rider);
      d += v * h;
      t += h;
    }
    if (d > limit) break;
    out.push(d);
  }
  while (out.length < o.times.length) out.push(undefined);
  return out;
}
