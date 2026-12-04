import type { ConnState, HeartRateMonitor, Trainer, TrainerSample } from './types';

/**
 * Fake trainer + HRM for trying the app without hardware.
 * ERG: follows the target with a little noise and lag.
 * SIM / free ride: rides at `manualPower` (change with [ and ] keys).
 */
export class SimulatedTrainer implements Trainer {
  kind = 'simulated' as const;
  name = 'Simulated trainer';
  canControl = true;
  onData?: (s: TrainerSample) => void;
  onState?: (s: ConnState) => void;
  manualPower = 180;
  state: ConnState = 'connecting';
  lastDataAt = 0;
  private target: number | null = null;
  private power = 0;
  private timer: number;
  /** simulating a dropout: no data until reconnected */
  private dropped = false;
  hr = 70;

  constructor(private speedFactor = 1) {
    this.timer = window.setInterval(() => this.tick(0.25 * this.speedFactor), 250);
    queueMicrotask(() => this.setState('connected'));
  }

  private setState(s: ConnState) {
    this.state = s;
    this.onState?.(s);
  }

  /** Pretend the trainer dropped out: it tries to come back for a few seconds, then gives up (X key in a ride). */
  simulateDrop() {
    if (this.dropped) return;
    this.dropped = true;
    this.setState('reconnecting');
    this.onData?.({ power: 0, cadence: 0 });
    setTimeout(() => {
      if (this.dropped) this.setState('disconnected');
    }, 4000);
  }

  async reconnect() {
    this.setState('reconnecting');
    await new Promise((r) => setTimeout(r, 800));
    this.dropped = false;
    this.setState('connected');
  }

  private tick(dt: number) {
    if (this.dropped) return;
    const goal = this.target ?? this.manualPower;
    this.power += (goal - this.power) * Math.min(1, dt * 1.5);
    const noisy = Math.max(0, Math.round(this.power + (Math.random() - 0.5) * 8));
    const hrGoal = 62 + noisy * 0.42;
    this.hr += (hrGoal - this.hr) * Math.min(1, dt / 25);
    this.lastDataAt = performance.now();
    this.onData?.({ power: noisy, cadence: noisy > 5 ? Math.round(88 + (Math.random() - 0.5) * 4) : 0 });
  }

  async setTargetPower(watts: number) {
    this.target = watts;
  }
  async setGrade(_grade: number) {
    this.target = null;
  }
  disconnect() {
    window.clearInterval(this.timer);
    this.setState('disconnected');
  }
}

export class SimulatedHrm implements HeartRateMonitor {
  name = 'Simulated HRM';
  onHeartRate?: (bpm: number) => void;
  onState?: (s: ConnState) => void;
  state: ConnState = 'connecting';
  lastDataAt = 0;
  private timer: number;
  constructor(trainer: SimulatedTrainer) {
    this.timer = window.setInterval(() => {
      this.lastDataAt = performance.now();
      this.onHeartRate?.(Math.round(trainer.hr));
    }, 1000);
    queueMicrotask(() => {
      this.state = 'connected';
      this.onState?.('connected');
    });
  }
  async reconnect() {
    this.state = 'connected';
    this.onState?.('connected');
  }
  disconnect() {
    window.clearInterval(this.timer);
    this.state = 'disconnected';
    this.onState?.('disconnected');
  }
}
