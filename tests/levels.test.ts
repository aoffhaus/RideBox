import { describe, expect, it } from 'vitest';
import type { RideRecord } from '../src/app/recorder';
import { activityOutcome, applyOutcome, computeLevels, difficultyLabel, normalizeWorkoutName, rateRide, rateWorkout, rideOutcome, smoothedNp, startLevels, stravaWorkout } from '../src/training/levels';
import type { StravaActivity } from '../src/training/model';
import { flatten, plannedStats } from '../src/workout/model';
import { BUILTIN_WORKOUTS } from '../src/workout/builtin';
import { parseText } from '../src/workout/parsers';

const byName = (n: string) => BUILTIN_WORKOUTS.find((w) => w.name === n)!;

describe('rateWorkout', () => {
  it('puts workouts in the zone they train', () => {
    expect(rateWorkout(byName('Sweet Spot 3x12'), 250).zone).toBe('sweetspot');
    expect(rateWorkout(byName('VO2 Max 5x3'), 250).zone).toBe('vo2max');
    expect(rateWorkout(byName('Endurance 60'), 250).zone).toBe('endurance');
    // overs and unders merge into one threshold block
    expect(rateWorkout(byName('Over-Unders 3x9'), 250).zone).toBe('threshold');
    // many short efforts at 130% are VO2max work, not anaerobic
    expect(rateWorkout(byName('30/30s'), 250).zone).toBe('vo2max');
    expect(rateWorkout(byName('Ramp Test'), 250).zone).toBe('test');
    expect(rateWorkout(parseText('# Sprints\n15m 55%\n8x(30s 150%, 4m30s 45%)\n10m 50%'), 250).zone).toBe('anaerobic');
    // 2-minute efforts at 124% are VO2max, not anaerobic
    const vo2 = rateWorkout(parseText('# Monadnock\n15m 55%\n6x(2m 124%, 2m 40%)\n15m 50%'), 250);
    expect(vo2.zone).toBe('vo2max');
    expect(vo2.level).toBeLessThan(8);
    expect(rateWorkout(parseText('# Short\n15m 55%\n8x(1m 130%, 3m 45%)\n10m 50%'), 250).zone).toBe('anaerobic');
  });

  it('rates longer and harder versions higher', () => {
    const r = (t: string) => rateWorkout(parseText(t), 250).level;
    expect(r('# a\n10m 55%\n2x(20m 97%, 5m 50%)\n5m 50%')).toBeGreaterThan(r('# b\n10m 55%\n3x(8m 97%, 5m 50%)\n5m 50%'));
    expect(r('# a\n10m 55%\n3x(20m 90%, 5m 50%)\n5m 50%')).toBeGreaterThan(r('# b\n10m 55%\n3x(12m 90%, 5m 50%)\n5m 50%'));
    expect(r('# a\n3h 68%')).toBeGreaterThan(r('# b\n1h 68%'));
    for (const w of BUILTIN_WORKOUTS) {
      const l = rateWorkout(w, 250).level;
      expect(l).toBeGreaterThanOrEqual(1);
      expect(l).toBeLessThanOrEqual(10);
    }
  });
});

const rideWith = (laps: { target: number; power: number; secs: number }[], feel?: number): RideRecord => {
  const samples: RideRecord['samples'] = [];
  const out: RideRecord['laps'] = [];
  for (const l of laps) {
    const start = samples.length;
    for (let i = 0; i < l.secs; i++) samples.push({ t: 0, elapsed: samples.length, power: l.power, speed: 0, distance: 0, altitude: 0, target: l.target });
    out.push({ startIndex: start, endIndex: samples.length, target: l.target });
  }
  return { id: 'r', name: 'r', routeName: '', startTime: 0, ftp: 250, samples, laps: out, summary: {} as RideRecord['summary'], feel };
};

describe('rateWorkout across zones', () => {
  const lvl = (t: string) => rateWorkout(parseText(t), 250);
  it('rates comparable stress alike in different zones', () => {
    const ss = lvl('# SS\n10m @50%\n3x12m @90%, 4m @55%\n5m @50%');
    const thr = lvl('# Thr\n10m @50%\n3x10m @100%, 5m @55%\n5m @50%');
    const vo2 = lvl('# VO2\n10m @50%\n4x3m @112%, 3m @55%\n5m @50%');
    for (const r of [ss, thr, vo2]) expect(r.level).toBeGreaterThan(3);
    expect(Math.abs(ss.level - thr.level)).toBeLessThan(2.5);
    expect(Math.abs(thr.level - vo2.level)).toBeLessThan(2.5);
  });
  it('rates short on/off efforts below the same work in longer blocks', () => {
    const short = lvl('# a\n10m @50%\n30x(30s @120%, 30s @55%)\n5m @50%');
    const long = lvl('# b\n10m @50%\n5x3m @120%, 3m @55%\n5m @50%');
    expect(short.zone).toBe('vo2max');
    expect(long.level).toBeGreaterThan(short.level);
  });
});

describe('rateRide', () => {
  // deterministic wobble so the "ride" isn't a clean ERG file
  const wob = (i: number) => 1 + 0.12 * Math.sin(i * 1.7) + 0.08 * Math.sin(i * 0.31);
  const ride = (parts: [minutes: number, watts: number][], spikes: number | number[] = 0) => {
    const p: number[] = [];
    for (const [m, watts] of parts) for (let i = 0; i < m * 60; i++) p.push(Math.max(0, watts * wob(p.length)));
    for (const [, start] of (Array.isArray(spikes) ? spikes : Array.from({ length: spikes }, (_, k) => 600 + k * 400)).entries()) for (let i = 0; i < (Array.isArray(spikes) ? 20 : 10); i++) p[start + i] = Array.isArray(spikes) ? 700 : 800;
    return p;
  };
  const FTP = 250;
  it('rates a hilly ride by its sustained climbs, not the descents between them', () => {
    const hills = ride([[10, 150], [10, 240], [6, 90], [10, 255], [6, 90], [10, 150]]);
    const r = rateRide(hills, FTP)!;
    expect(['sweetspot', 'threshold']).toContain(r.zone);
    expect(r.level).toBeGreaterThan(1);
  });
  it('does not let sprints turn an easy ride into an anaerobic one', () => {
    const r = rateRide(ride([[100, 160]], 8), FTP)!;
    expect(r.zone).toBe('endurance');
  });
  it('rates a sprint session anaerobic, and VO2max repeats VO2max', () => {
    const sprints = ride([[10, 130], ...Array.from({ length: 10 }, () => [3, 110] as [number, number])], Array.from({ length: 10 }, (_, k) => 600 + k * 200));
    expect(rateRide(sprints, FTP)).toMatchObject({ zone: 'anaerobic' });
    const vo2 = ride([[15, 150], [3, 290], [3, 120], [3, 290], [3, 120], [3, 290], [3, 120], [3, 290], [10, 130]]);
    expect(rateRide(vo2, FTP)).toMatchObject({ zone: 'vo2max' });
  });
  it('rates a harder ride above an easier one in the same zone', () => {
    const short = rateRide(ride([[10, 150], [2 * 12, 225], [10, 150]]), FTP)!;
    const long = rateRide(ride([[10, 150], [4 * 12, 225], [10, 150]]), FTP)!;
    expect(short.zone).toBe(long.zone);
    expect(long.level).toBeGreaterThan(short.level);
  });
  it("ignores short or easy rides", () => {
    expect(rateRide(ride([[15, 200]]), FTP)).toBeUndefined();
    expect(rateRide(ride([[50, 140]]), FTP)).toBeUndefined();
    expect(rateRide(ride([[60, 100]]), FTP)).toBeUndefined();
  });
  it('rates recent unplanned rides in computeLevels, and not old ones', () => {
    const now = Date.UTC(2026, 11, 3);
    const mk = (id: string, daysAgo: number) =>
      ({ id, stravaId: 1, name: 'Hills', sportType: 'Ride', start: now - daysAgo * 86400000, movingTime: 3600, distance: 30000, weightedWatts: 230, deviceWatts: true }) as StravaActivity;
    const power = ride([[10, 150], [10, 240], [6, 90], [10, 255], [6, 90], [10, 150]]);
    const recent = mk('strava-1', 5);
    const old = mk('strava-2', 45);
    const withPower = new Map([[recent.id, power], [old.id, power]]);
    const res = computeLevels([], [recent, old], [], [], FTP, now, undefined, undefined, withPower);
    expect(res.history).toHaveLength(1);
    expect(res.history[0].name).toBe('Hills');
  });
});

describe('rideOutcome', () => {
  const plan = [
    { target: 125, power: 125, secs: 600 },
    { target: 240, power: 240, secs: 1200 },
    { target: 125, power: 110, secs: 300 },
  ];
  it('passes a workout ridden as planned (easy laps don\'t count)', () => {
    expect(rideOutcome(rideWith(plan), 2100).outcome).toBe('pass');
  });
  it('fails when work intervals fall well short or the ride is cut short', () => {
    expect(rideOutcome(rideWith([plan[0], { ...plan[1], power: 190 }, plan[2]]), 2100).outcome).toBe('fail');
    expect(rideOutcome(rideWith([plan[0], { ...plan[1], secs: 600 }]), 2100).outcome).toBe('fail');
    expect(rideOutcome(rideWith([plan[0], { ...plan[1], power: 218 }, plan[2]]), 2100).outcome).toBe('struggle');
  });
  it('ignores the first seconds of a work lap', () => {
    const r = rideWith([plan[0], { target: 240, power: 240, secs: 1200 }, plan[2]]);
    for (let i = 600; i < 610; i++) r.samples[i].power = 0;
    expect(rideOutcome(r, 2100).outcome).toBe('pass');
  });
  it('counts an all-out feel on a barely-held workout as a struggle', () => {
    expect(rideOutcome(rideWith([plan[0], { ...plan[1], power: 232 }, plan[2]], 5), 2100).outcome).toBe('struggle');
  });
});

describe('level updates', () => {
  const L = { ...startLevels(), threshold: 4 };
  it('raises a level to a harder workout that was completed', () => {
    expect(applyOutcome(L, { zone: 'threshold', level: 5 }, 'pass').threshold).toBe(5.2);
    expect(applyOutcome(L, { zone: 'threshold', level: 5 }, 'pass', 2).threshold).toBe(5.5);
  });
  it('keeps the level for easy or struggled workouts, lowers it a little on a failure', () => {
    expect(applyOutcome(L, { zone: 'threshold', level: 2 }, 'pass').threshold).toBe(4);
    expect(applyOutcome(L, { zone: 'threshold', level: 5 }, 'struggle').threshold).toBe(4);
    expect(applyOutcome(L, { zone: 'threshold', level: 4 }, 'fail').threshold).toBe(3.7);
    expect(applyOutcome(L, { zone: 'threshold', level: 6 }, 'fail').threshold).toBe(4); // failing a stretch costs nothing
  });
  it('sets the first level in a zone from the first workout', () => {
    expect(applyOutcome(startLevels(), { zone: 'vo2max', level: 5 }, 'pass').vo2max).toBe(5);
    expect(applyOutcome(startLevels(), { zone: 'vo2max', level: 5 }, 'fail').vo2max).toBe(4);
    expect(difficultyLabel({ zone: 'vo2max', level: 5 }, startLevels()).label).toBe('Not rated yet');
  });

  it('labels workouts relative to the level', () => {
    expect(difficultyLabel({ zone: 'threshold', level: 2.5 }, L).label).toBe('Easy');
    expect(difficultyLabel({ zone: 'threshold', level: 4.3 }, L).label).toBe('Productive');
    expect(difficultyLabel({ zone: 'threshold', level: 5.3 }, L).label).toBe('Challenging');
    expect(difficultyLabel({ zone: 'threshold', level: 6 }, L).label).toBe('Very hard');
  });
});

describe('computeLevels', () => {
  it('replays rides linked to workouts, and decays untrained zones', () => {
    const w = parseText('# Thr\n10m 55%\n2x(20m 97%, 5m 50%)\n5m 50%');
    const rating = rateWorkout(w, 250);
    const ride = { ...rideWith([{ target: 137, power: 137, secs: 600 }, { target: 242, power: 245, secs: 1200 }, { target: 125, power: 125, secs: 300 }, { target: 242, power: 245, secs: 1200 }, { target: 125, power: 125, secs: 600 }]), id: 'r1', workoutName: 'Thr', startTime: Date.UTC(2026, 0, 5) };
    const now = Date.UTC(2026, 0, 10);
    const { levels, history } = computeLevels([ride], [], [], [w], 250, now);
    expect(levels.threshold).toBeCloseTo(rating.level, 5); // first workout in a zone sets the level
    expect(history).toHaveLength(1);
    const later = computeLevels([ride], [], [], [w], 250, Date.UTC(2026, 2, 30)).levels.threshold!;
    expect(later).toBeLessThan(levels.threshold!);
    expect(levels.vo2max).toBeNull();
  });

  it('decays an idle zone by 0.1 a week after 4 weeks, however much other zones are ridden', () => {
    const w = parseText('# Thr\n10m 55%\n2x(20m 97%, 5m 50%)\n5m 50%');
    const t0 = Date.UTC(2026, 0, 5);
    const day = 86_400_000;
    const ride = { ...rideWith([{ target: 137, power: 137, secs: 600 }, { target: 242, power: 245, secs: 1200 }, { target: 125, power: 125, secs: 300 }, { target: 242, power: 245, secs: 1200 }, { target: 125, power: 125, secs: 600 }]), id: 'r1', workoutName: 'Thr', startTime: t0 };
    // three long endurance rides a week for 10 weeks, no threshold work
    const acts = Array.from({ length: 30 }, (_, i) => ({
      id: `strava-${i}`, stravaId: i + 1, name: 'Long ride', sportType: 'Ride',
      start: t0 + (Math.floor(i / 3) * 7 + 1 + 2 * (i % 3)) * day, movingTime: 2 * 3600, distance: 60000, weightedWatts: 160, deviceWatts: true,
    }));
    const now = t0 + 70 * day + 3600_000;
    const start = computeLevels([ride], [], [], [w], 250, t0 + day).levels.threshold!;
    const idle = computeLevels([ride], acts, [], [w], 250, now).levels.threshold!;
    expect(idle).toBeCloseTo(start - 0.6, 5); // 10 weeks idle = 6 weeks of decay
    expect(computeLevels([ride], [], [], [w], 250, now).levels.threshold!).toBeCloseTo(idle, 5);
  });

  describe('Strava rides matched to workouts by name', () => {
    const w = parseText('# Warlow -1\n10m 55%\n2x(20m 97%, 5m 50%)\n5m 50%');
    const planned = plannedStats(flatten(w), 250);
    const act = (over: Partial<StravaActivity> = {}): StravaActivity => ({
      id: 'strava-9', stravaId: 9, name: 'Zwift - TrainerRoad: Warlow -1', sportType: 'VirtualRide', start: Date.UTC(2026, 0, 5),
      movingTime: planned.duration, distance: 0, weightedWatts: Math.round(planned.np), deviceWatts: true, ...over,
    });
    const now = Date.UTC(2026, 0, 6);

    it('normalizes the names other apps upload', () => {
      expect(normalizeWorkoutName('Zwift - TrainerRoad: Warlow -1')).toBe('warlow -1');
      expect(normalizeWorkoutName('TrainerRoad - Warlow  -1')).toBe('warlow -1');
      expect(normalizeWorkoutName('Warlow -1')).toBe('warlow -1');
      expect(normalizeWorkoutName('Zwift - Group Ride: The HERD')).toBe('group ride: the herd');
    });

    it('rates a matched ride as its workout, whatever its length', () => {
      const { levels, history } = computeLevels([], [act()], [], [w], 250, now);
      expect(history).toHaveLength(1);
      expect(history[0].zone).toBe('threshold');
      expect(levels.threshold).toBeCloseTo(rateWorkout(w, 250).level, 5);
    });

    it('judges the outcome from NP against plan and moving time against length', () => {
      expect(activityOutcome(act(), w, 250)?.outcome).toBe('pass');
      expect(activityOutcome(act({ weightedWatts: planned.np * 0.9 }), w, 250)?.outcome).toBe('struggle');
      expect(activityOutcome(act({ weightedWatts: planned.np * 0.8 }), w, 250)?.outcome).toBe('fail');
      expect(activityOutcome(act({ movingTime: planned.duration * 0.6 }), w, 250)?.outcome).toBe('fail');
      expect(activityOutcome(act({ deviceWatts: false }), w, 250)).toBeUndefined();
    });

    it('compares against a planned NP smoothed like the ride\'s, so on/off workouts ridden as planned pass', () => {
      const vo2 = parseText('# 30/30\n10m 50%\n10x(30s 130%, 30s 40%)\n10m 50%');
      const raw = plannedStats(flatten(vo2), 250).np;
      const smooth = smoothedNp(vo2, 250);
      expect(smooth).toBeLessThan(raw * 0.95); // 30 s smoothing flattens 30/30s
      const ride = act({ name: '30/30', weightedWatts: smooth, movingTime: plannedStats(flatten(vo2), 250).duration });
      expect(activityOutcome(ride, vo2, 250)?.outcome).toBe('pass');
    });

    it('prefers the calendar workout the ride completed, if the names match', () => {
      const harder = parseText('# Warlow -1\n10m 55%\n3x(20m 99%, 5m 50%)\n5m 50%');
      const cal = [{ id: 'p', date: '2026-01-05', workout: harder, status: 'done' as const, origin: 'manual' as const, stravaId: 'strava-9', createdAt: 0 }];
      expect(stravaWorkout(act(), cal, [w])).toBe(harder);
      expect(stravaWorkout(act({ name: 'Morning Ride' }), cal, [w])).toBeUndefined();
    });

    it('ignores Strava copies of RideBox rides and falls back to endurance for unmatched rides', () => {
      const ride = { ...rideWith([{ target: 125, power: 125, secs: 60 }]), id: 'r1', startTime: Date.UTC(2026, 0, 5) + 30_000 };
      expect(computeLevels([ride], [act()], [], [w], 250, now).history).toHaveLength(0);
      const long = act({ name: 'Saturday laps', sportType: 'Ride', movingTime: 3 * 3600, weightedWatts: 170 });
      expect(computeLevels([], [long], [], [w], 250, now).history[0].zone).toBe('endurance');
    });
  });

  it('counts long steady outdoor rides as endurance', () => {
    const act = { id: 'strava-1', stravaId: 1, name: 'Long ride', sportType: 'Ride', start: Date.UTC(2026, 0, 5), movingTime: 3 * 3600, distance: 90000, weightedWatts: 170, deviceWatts: true };
    expect(computeLevels([], [act], [], [], 250, Date.UTC(2026, 0, 6)).levels.endurance).toBeGreaterThan(5);
  });
});
