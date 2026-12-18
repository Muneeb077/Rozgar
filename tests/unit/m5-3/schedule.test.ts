/** M5-3 watcher scheduler: interval, setup gate, enabled switch, catch-up on wake, never doubled. */
import { describe, expect, it } from 'vitest';
import { defaultSettings, type Settings } from '../../../src/shared/contracts';
import type { PowerMonitorLike, SchedulerClock } from '../../../src/main/scheduler/scheduler';
import { watcherSetupGate } from '../../../src/main/scheduler/setup';
import { createWatcherScheduler } from '../../../src/main/watcher/schedule';
import type { WatcherTrigger } from '../../../src/main/watcher/service';

const H = 3_600_000;

function harness(opts: { lastRunAt?: string | null; ready?: boolean } = {}) {
  let now = Date.parse('2026-12-08T12:00:00.000Z');
  const timers: Array<{ at: number; fn: () => void; id: number }> = [];
  let nextId = 1;
  let fires = 0;
  const clock: SchedulerClock = {
    now: () => new Date(now),
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.push({ at: now + ms, fn, id });
      return id;
    },
    clearTimeout: (h) => {
      const i = timers.findIndex((t) => t.id === h);
      if (i >= 0) timers.splice(i, 1);
    },
  };
  const listeners = new Map<string, () => void>();
  const power: PowerMonitorLike = {
    on: (e, l) => listeners.set(e, l),
    removeListener: (e) => listeners.delete(e),
  };
  const settings: Settings = defaultSettings();
  const starts: WatcherTrigger[] = [];
  let running = false;
  let lastStarted: string | null = null;
  let ready = opts.ready ?? true;
  const watcher = {
    start(trigger: WatcherTrigger) {
      if (running) return { started: false };
      starts.push(trigger);
      lastStarted = new Date(now).toISOString();
      return { started: true };
    },
    isRunning: () => running,
    cancel: () => {
      const was = running;
      running = false;
      return was;
    },
    lastRunAt: () => opts.lastRunAt ?? null,
    lastStartedAt: () => lastStarted,
  };
  const s = createWatcherScheduler({ watcher, settings: { get: () => settings }, clock, powerMonitor: power, ready: () => ready });
  return {
    s,
    starts,
    settings,
    listeners,
    setRunning: (v: boolean) => (running = v),
    setReady: (v: boolean) => (ready = v),
    fires: () => fires,
    /** Moves time forward, firing due timers in order. */
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const t = timers[0];
        if (!t || t.at > end) break;
        timers.shift();
        now = t.at;
        fires++;
        t.fn();
      }
      now = end;
    },
    sleepThrough(ms: number) {
      now += ms;
    },
  };
}

describe('watcher scheduler', () => {
  it('runs at start when never run, then every interval (default 24 h)', () => {
    const h = harness();
    h.s.start();
    expect(h.starts).toEqual(['catch_up']);
    h.advance(23 * H);
    expect(h.starts).toHaveLength(1);
    h.advance(1 * H + 1000);
    expect(h.starts).toEqual(['catch_up', 'schedule']);
    h.settings.watchlist.pageCheckIntervalHours = 48;
    h.advance(24 * H + 1000);
    expect(h.starts).toHaveLength(2);
    h.advance(24 * H);
    expect(h.starts).toHaveLength(3);
  });

  it('after a restart waits for the interval since the last run', () => {
    const h = harness({ lastRunAt: '2026-12-08T06:00:00.000Z' });
    h.s.start();
    expect(h.starts).toEqual([]);
    h.advance(17 * H);
    expect(h.starts).toEqual([]);
    h.advance(H + 60_000);
    expect(h.starts).toEqual(['schedule']);
  });

  it('nothing runs while page checks are off or the setup is not finished', () => {
    const h = harness({ ready: false });
    h.s.start();
    h.advance(30 * H);
    expect(h.starts).toEqual([]);
    h.setReady(true);
    h.settings.watchlist.pageChecksEnabled = false;
    h.advance(30 * H);
    expect(h.starts).toEqual([]);
    expect(h.s.nextRunAt()).toBeNull();
    h.settings.watchlist.pageChecksEnabled = true;
    h.advance(16 * 60_000);
    expect(h.starts).toHaveLength(1);
  });

  it('B5-A09: overdue but blocked (setup not finished, switched off, or a run in progress) wakes at most every 15 min', () => {
    const h = harness({ ready: false });
    h.s.start();
    h.advance(60 * 60_000);
    expect(h.fires()).toBeLessThanOrEqual(4);
    h.setReady(true);
    h.settings.watchlist.pageChecksEnabled = false;
    const off = h.fires();
    h.advance(60 * 60_000);
    expect(h.fires() - off).toBeLessThanOrEqual(4);
    h.settings.watchlist.pageChecksEnabled = true;
    h.setRunning(true);
    const busy = h.fires();
    h.advance(60 * 60_000);
    expect(h.fires() - busy).toBeLessThanOrEqual(4);
    expect(h.starts).toEqual([]);
    h.setRunning(false);
    h.advance(15 * 60_000);
    expect(h.starts).toHaveLength(1);
  });

  it('catches up on wake after sleeping past the slot', () => {
    const h = harness({ lastRunAt: '2026-12-08T11:00:00.000Z' });
    h.s.start();
    h.sleepThrough(40 * H);
    h.listeners.get('resume')!();
    expect(h.starts).toEqual(['catch_up']);
  });

  it('never doubles a run in progress; stop cancels and removes listeners', () => {
    const h = harness();
    h.setRunning(true);
    h.s.start();
    h.advance(H);
    expect(h.starts).toEqual([]);
    h.s.stop();
    expect(h.listeners.size).toBe(0);
  });

  it('the gate is the first-run setup gate (B3-A04)', () => {
    const settings = defaultSettings();
    const gate = watcherSetupGate({ settings: { get: () => settings }, hasMasterResume: () => true, lastDiscoveryStartedAt: () => null });
    expect(gate()).toBe(false);
    settings.onboarding.finishedAt = '2026-12-01T00:00:00.000Z';
    expect(gate()).toBe(true);
    expect(watcherSetupGate({ settings: { get: () => settings }, hasMasterResume: () => false, lastDiscoveryStartedAt: () => null })()).toBe(false);
  });
});
