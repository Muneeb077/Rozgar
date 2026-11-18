/**
 * M4-1 carry-overs: B3-A04 (no scheduled / catch-up run before the setup is done), B3-X02 (trailing
 * tracker sync after a throttled focus), B3-06 (tracker last synced). Fake clocks only.
 */
import { describe, expect, it } from 'vitest';
import { defaultSettings } from '../../../src/shared/contracts';
import type { RunTrigger, StartResult } from '../../../src/main/discovery';
import { createScheduler, type SchedulerClock } from '../../../src/main/scheduler';
import { createTrackerSync } from '../../../src/main/sync';

// ---------------------------------------------------------------------------------------------- B3-A04

class Clock implements SchedulerClock {
  timers: { id: number; at: number; fn: () => void }[] = [];
  seq = 0;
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
  advanceTo(target: Date) {
    for (;;) {
      const next = [...this.timers].sort((a, b) => a.at - b.at)[0];
      if (!next || next.at > target.getTime()) break;
      this.timers = this.timers.filter((t) => t !== next);
      this.current = new Date(Math.max(next.at, this.current.getTime()));
      next.fn();
    }
    this.current = new Date(target);
  }
}

const at = (day: number, h: number, m = 0) => new Date(2026, 10, day, h, m);

function discovery(clock: Clock) {
  const d = {
    calls: [] as RunTrigger[],
    last: null as string | null,
    start(trigger: RunTrigger): StartResult {
      d.calls.push(trigger);
      d.last = clock.now().toISOString();
      return { started: true, runId: `run-${d.calls.length}`, done: Promise.resolve(null) };
    },
    cancel: () => false,
    isRunning: () => false,
    lastStartedAt: () => d.last,
  };
  return d;
}

describe('B3-A04: no scheduled or catch-up run until the setup is finished', () => {
  it('no catch-up at start and no scheduled run while not ready; manual runs still start', () => {
    const clock = new Clock(at(17, 10)); // 09:00 slot missed
    const d = discovery(clock);
    const ready = false;
    const settings = defaultSettings();
    const s = createScheduler({ discovery: d, settings: { get: () => settings }, clock, ready: () => ready });
    s.start();
    expect(d.calls).toEqual([]);
    clock.advanceTo(at(17, 17, 1)); // 17:00 slot passes
    expect(d.calls).toEqual([]);
    s.check(); // wake
    expect(d.calls).toEqual([]);
    expect(s.runNow().started).toBe(true);
    expect(d.calls).toEqual(['manual']);
  });

  it('after the setup finishes the normal schedule and catch-up resume', () => {
    const clock = new Clock(at(17, 10));
    const d = discovery(clock);
    let ready = false;
    const settings = defaultSettings();
    const s = createScheduler({ discovery: d, settings: { get: () => settings }, clock, ready: () => ready });
    s.start();
    // The user finishes the setup with a first search at 10:30.
    clock.advanceTo(at(17, 10, 30));
    s.runNow();
    ready = true;
    s.check(); // the 09:00 slot is served by that run: no extra catch-up
    expect(d.calls).toEqual(['manual']);
    clock.advanceTo(at(17, 17, 0));
    expect(d.calls).toEqual(['manual', 'schedule']);
    // A missed slot while asleep is caught up on wake.
    clock.current = at(18, 10);
    s.check();
    expect(d.calls).toEqual(['manual', 'schedule', 'catch_up']);
  });

  it('a throwing readiness check counts as not ready', () => {
    const clock = new Clock(at(17, 10));
    const d = discovery(clock);
    const settings = defaultSettings();
    const s = createScheduler({
      discovery: d,
      settings: { get: () => settings },
      clock,
      ready: () => {
        throw new Error('db closed');
      },
    });
    s.start();
    expect(d.calls).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------- B3-X02 / B3-06

class Timers {
  queue: { id: number; due: number; fn: () => void }[] = [];
  seq = 0;
  constructor(private readonly now: () => number) {}
  setTimeout = (fn: () => void, ms: number) => {
    const id = ++this.seq;
    this.queue.push({ id, due: this.now() + ms, fn });
    return id;
  };
  clearTimeout = (h: unknown) => {
    this.queue = this.queue.filter((t) => t.id !== h);
  };
}

function syncHarness() {
  let now = Date.parse('2026-11-17T12:00:00.000Z');
  const timers = new Timers(() => now);
  let reads = 0;
  let readOk = true;
  const sync = createTrackerSync({
    repo: { pendingTrackerAppends: () => [], withTrackerRows: () => [], setStatus: () => undefined },
    appendToTracker: () => Promise.resolve(null),
    tracker: {
      readStatuses: () => {
        reads++;
        return Promise.resolve(
          readOk
            ? { ok: true as const, value: { statuses: new Map(), rowCount: 0, issueCount: 0 } }
            : { ok: false as const, reason: 'busy' as const, message: 'busy' },
        );
      },
    } as never,
    now: () => now,
    timers,
  });
  return {
    sync,
    timers,
    reads: () => reads,
    setReadOk: (v: boolean) => (readOk = v),
    advance: async (ms: number) => {
      now += ms;
      for (const t of [...timers.queue].filter((x) => x.due <= now)) {
        timers.queue = timers.queue.filter((x) => x !== t);
        t.fn();
      }
      await new Promise((r) => setImmediate(r));
    },
  };
}

describe('B3-X02: a focus inside the 30 s throttle schedules one trailing sync', () => {
  it('runs once when the window ends; more focuses in the window coalesce', async () => {
    const h = syncHarness();
    await h.sync.sync('startup');
    expect(h.reads()).toBe(1);
    await h.advance(5_000);
    expect(await h.sync.sync('focus')).toBeNull();
    await h.advance(5_000);
    expect(await h.sync.sync('focus')).toBeNull();
    expect(h.timers.queue).toHaveLength(1);
    await h.advance(19_999); // 29.999 s after the startup sync
    expect(h.reads()).toBe(1);
    await h.advance(1);
    expect(h.reads()).toBe(2);
    expect(h.timers.queue).toHaveLength(0);
  });

  it('a sync that runs anyway (search) before the window ends cancels the trailing one', async () => {
    const h = syncHarness();
    await h.sync.sync('startup');
    await h.advance(10_000);
    await h.sync.sync('focus');
    expect(h.timers.queue).toHaveLength(1);
    await h.sync.sync('discovery');
    expect(h.timers.queue).toHaveLength(0);
    expect(h.reads()).toBe(2);
  });

  it('dispose (quit) cancels it and later syncs do nothing', async () => {
    const h = syncHarness();
    await h.sync.sync('startup');
    await h.advance(1_000);
    await h.sync.sync('focus');
    h.sync.dispose();
    expect(h.timers.queue).toHaveLength(0);
    await h.advance(60_000);
    expect(await h.sync.sync('manual')).toBeNull();
    expect(h.reads()).toBe(1);
  });
});

describe('B3-06: tracker last synced', () => {
  it('is null until a read succeeds, then the time of that sync; a failed read keeps the old time', async () => {
    const h = syncHarness();
    expect(h.sync.lastSyncedAt()).toBeNull();
    h.setReadOk(false);
    await h.sync.sync('startup');
    expect(h.sync.lastSyncedAt()).toBeNull();
    h.setReadOk(true);
    await h.advance(1_000);
    await h.sync.sync('manual');
    expect(h.sync.lastSyncedAt()).toBe('2026-11-17T12:00:01.000Z');
    h.setReadOk(false);
    await h.advance(1_000);
    await h.sync.sync('manual');
    expect(h.sync.lastSyncedAt()).toBe('2026-11-17T12:00:01.000Z');
  });
});
