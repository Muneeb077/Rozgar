import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import type { Settings } from '../../../src/shared/contracts';
import { defaultSettings } from '../../../src/shared/contracts';
import type { RunTrigger, StartResult } from '../../../src/main/discovery';
import { createScheduler, nextSlot, previousSlot, type PowerMonitorLike, type SchedulerClock } from '../../../src/main/scheduler';

/** Local wall-clock time on 2026-11-<day> (the scheduler works in local time). */
const at = (day: number, h: number, m = 0) => new Date(2026, 10, day, h, m);

class FakeClock implements SchedulerClock {
  private timers: Array<{ id: number; at: number; fn: () => void }> = [];
  private seq = 0;
  constructor(public current: Date) {}
  now = () => new Date(this.current);
  setTimeout = (fn: () => void, ms: number) => {
    const id = ++this.seq;
    this.timers.push({ id, at: this.current.getTime() + ms, fn });
    return id;
  };
  clearTimeout = (h: unknown) => {
    this.timers = this.timers.filter((t) => t.id !== h);
  };
  get pending() {
    return this.timers.length;
  }
  /** Fires due timers in order up to `target`. */
  advanceTo(target: Date) {
    for (;;) {
      const next = [...this.timers].sort((a, b) => a.at - b.at)[0];
      if (!next || next.at > target.getTime()) break;
      this.timers = this.timers.filter((t) => t !== next);
      // A timer that was due while asleep fires "now", never in the past.
      this.current = new Date(Math.max(next.at, this.current.getTime()));
      next.fn();
    }
    this.current = new Date(target);
  }
  /** The laptop sleeps: time passes, no timer fires. */
  sleepUntil(target: Date) {
    this.current = new Date(target);
  }
}

class FakePower extends EventEmitter implements PowerMonitorLike {
  override on(event: 'resume' | 'unlock-screen', l: () => void) {
    return super.on(event, l);
  }
  override removeListener(event: 'resume' | 'unlock-screen', l: () => void) {
    return super.removeListener(event, l);
  }
}

function fakeDiscovery(clock: FakeClock, lastStartedAt: Date | null = null) {
  const d = {
    calls: [] as RunTrigger[],
    running: false,
    cancels: 0,
    last: lastStartedAt?.toISOString() ?? null,
    start(trigger: RunTrigger): StartResult {
      if (d.running) return { started: false, runId: 'busy', done: Promise.resolve(null) };
      d.calls.push(trigger);
      d.last = clock.now().toISOString();
      return { started: true, runId: `run-${d.calls.length}`, done: Promise.resolve(null) };
    },
    cancel: () => {
      d.cancels++;
      return d.running;
    },
    isRunning: () => d.running,
    lastStartedAt: () => d.last,
  };
  return d;
}

function settingsWith(times: string[]) {
  const s = defaultSettings();
  s.discovery.scheduleTimes = times;
  const listeners = new Set<(s: Settings) => void>();
  return {
    value: s,
    get: () => s,
    onChange(l: (s: Settings) => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    set(times: string[]) {
      s.discovery.scheduleTimes = times;
      for (const l of listeners) l(s);
    },
  };
}

describe('slot math', () => {
  it('previous/next slot across midnight', () => {
    const times = ['17:00', '09:00'];
    expect(previousSlot(at(12, 8), times)).toEqual(at(11, 17));
    expect(previousSlot(at(12, 9), times)).toEqual(at(12, 9));
    expect(nextSlot(at(12, 9), times)).toEqual(at(12, 17));
    expect(nextSlot(at(12, 18), times)).toEqual(at(13, 9));
    expect(nextSlot(at(12, 18), [])).toBeNull();
  });
});

describe('scheduler', () => {
  it('runs at each scheduled time and re-arms', () => {
    const clock = new FakeClock(at(12, 8));
    const disc = fakeDiscovery(clock, at(11, 17, 1));
    const s = createScheduler({ discovery: disc, settings: settingsWith(['09:00', '17:00']), clock });
    s.start();
    expect(disc.calls).toEqual([]);
    expect(s.nextRunAt()).toBe(at(12, 9).toISOString());
    clock.advanceTo(at(12, 9, 1));
    expect(disc.calls).toEqual(['schedule']);
    clock.advanceTo(at(12, 16, 59));
    expect(disc.calls).toEqual(['schedule']);
    clock.advanceTo(at(13, 9, 30));
    expect(disc.calls).toEqual(['schedule', 'schedule', 'schedule']);
    expect(clock.pending).toBe(1);
  });

  it('catches up a missed slot on start, once', () => {
    const clock = new FakeClock(at(12, 10, 30));
    const disc = fakeDiscovery(clock, at(11, 17, 0));
    const s = createScheduler({ discovery: disc, settings: settingsWith(['09:00', '17:00']), clock });
    s.start();
    expect(disc.calls).toEqual(['catch_up']);
    s.check();
    expect(disc.calls).toEqual(['catch_up']);
  });

  it('does not catch up when a run already happened after the slot', () => {
    const clock = new FakeClock(at(12, 10, 30));
    const disc = fakeDiscovery(clock, at(12, 9, 5));
    createScheduler({ discovery: disc, settings: settingsWith(['09:00', '17:00']), clock }).start();
    expect(disc.calls).toEqual([]);
  });

  it('a fresh install (never ran) runs once right away', () => {
    const clock = new FakeClock(at(12, 10));
    const disc = fakeDiscovery(clock, null);
    createScheduler({ discovery: disc, settings: settingsWith(['09:00']), clock }).start();
    expect(disc.calls).toEqual(['catch_up']);
  });

  it('runs a slot missed during sleep on resume', () => {
    const clock = new FakeClock(at(12, 16));
    const power = new FakePower();
    const disc = fakeDiscovery(clock, at(12, 9));
    const s = createScheduler({ discovery: disc, settings: settingsWith(['09:00', '17:00']), clock, powerMonitor: power });
    s.start();
    clock.sleepUntil(at(12, 19, 45));
    expect(disc.calls).toEqual([]);
    power.emit('resume');
    expect(disc.calls).toEqual(['catch_up']);
    expect(s.nextRunAt()).toBe(at(13, 9).toISOString());
    power.emit('unlock-screen');
    expect(disc.calls).toEqual(['catch_up']);
  });

  it('a late timer (clock jumped while asleep, no resume event) is a catch-up; capped timers re-check', () => {
    const clock = new FakeClock(at(12, 8));
    const disc = fakeDiscovery(clock, at(11, 17, 1));
    createScheduler({ discovery: disc, settings: settingsWith(['09:00']), clock, maxTimerMs: 10 * 60_000 }).start();
    clock.sleepUntil(at(12, 11));
    clock.advanceTo(at(12, 11));
    expect(disc.calls).toEqual(['catch_up']);
  });

  it('never overlaps: a slot passing during a run is served by that run', () => {
    const clock = new FakeClock(at(12, 8, 55));
    const power = new FakePower();
    const disc = fakeDiscovery(clock, at(12, 8, 50));
    const s = createScheduler({ discovery: disc, settings: settingsWith(['09:00', '17:00']), clock, powerMonitor: power });
    s.start();
    disc.running = true;
    clock.advanceTo(at(12, 9, 1));
    expect(disc.calls).toEqual([]);
    expect(s.runNow()).toEqual({ started: false, runId: 'busy' });
    disc.running = false;
    power.emit('resume');
    expect(disc.calls).toEqual([]);
    expect(s.runNow()).toMatchObject({ started: true });
    expect(disc.calls).toEqual(['manual']);
  });

  it('cancel and stop', () => {
    const clock = new FakeClock(at(12, 8));
    const power = new FakePower();
    const disc = fakeDiscovery(clock, at(11, 17, 1));
    const s = createScheduler({ discovery: disc, settings: settingsWith(['09:00']), clock, powerMonitor: power });
    s.start();
    disc.running = true;
    expect(s.cancel()).toBe(true);
    s.stop();
    expect(disc.cancels).toBe(2);
    expect(clock.pending).toBe(0);
    expect(power.listenerCount('resume')).toBe(0);
    disc.running = false;
    clock.sleepUntil(at(12, 12));
    power.emit('resume');
    expect(disc.calls).toEqual([]);
    expect(s.nextRunAt()).toBeNull();
  });

  it('re-arms when the schedule changes; no times = no timer', () => {
    const clock = new FakeClock(at(12, 8));
    const settings = settingsWith(['09:00']);
    // Ran after yesterday's 20:00 too, so adding that slot does not trigger a catch-up.
    const disc = fakeDiscovery(clock, at(11, 20, 1));
    const s = createScheduler({ discovery: disc, settings, clock });
    s.start();
    settings.set(['08:30', '20:00']);
    expect(s.nextRunAt()).toBe(at(12, 8, 30).toISOString());
    clock.advanceTo(at(12, 8, 31));
    expect(disc.calls).toEqual(['schedule']);
    settings.set([]);
    expect(clock.pending).toBe(0);
    expect(s.nextRunAt()).toBeNull();
  });

  it('a start that throws is logged, not thrown', () => {
    const clock = new FakeClock(at(12, 10));
    const disc = fakeDiscovery(clock, null);
    disc.start = () => {
      throw new Error('db locked');
    };
    const s = createScheduler({ discovery: disc, settings: settingsWith(['09:00']), clock });
    expect(() => s.start()).not.toThrow();
    expect(s.runNow()).toEqual({ started: false, runId: null });
  });
});
