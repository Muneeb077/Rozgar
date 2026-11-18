/**
 * M4 Tester A: B4-01 end to end in main — the real `setupFinishedGate`, the real `app.finishSetup`
 * handler and the real scheduler, with a settings object that notifies like the store does. Fake clock.
 *
 * - Before "Finish setup" (resume imported, no first search): no scheduled / catch-up run.
 * - "Finish setup" without a first search: scheduled runs start (a missed slot is caught up at the
 *   scheduler's next timer, at most 15 min later), and a second Finish keeps the first time.
 * - No master resume: still nothing, even after Finish.
 */
import { describe, expect, it } from 'vitest';
import { defaultSettings, type Settings } from '../../../src/shared/contracts';
import type { RunTrigger, StartResult } from '../../../src/main/discovery';
import type { IpcHandlers } from '../../../src/main/ipc/router';
import { createScheduler, registerSetupHandlers, setupFinishedGate, type SchedulerClock } from '../../../src/main/scheduler';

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

function settingsStore() {
  let s: Settings = defaultSettings();
  const listeners = new Set<(s: Settings) => void>();
  return {
    get: () => s,
    setOnboardingFinished(finishedAt: string) {
      s = { ...s, onboarding: { ...s.onboarding, finishedAt } };
      for (const l of listeners) l(s);
      return s;
    },
    onChange(l: (s: Settings) => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

function rig(opts: { resume: boolean }) {
  const clock = new Clock(at(17, 10)); // the 09:00 slot was missed
  const settings = settingsStore();
  const calls: RunTrigger[] = [];
  let last: string | null = null;
  const discovery = {
    start(trigger: RunTrigger): StartResult {
      calls.push(trigger);
      last = clock.now().toISOString();
      return { started: true, runId: `run-${calls.length}`, done: Promise.resolve(null) };
    },
    cancel: () => false,
    isRunning: () => false,
    lastStartedAt: () => last,
  };
  const scheduler = createScheduler({
    discovery,
    settings,
    clock,
    ready: setupFinishedGate({ settings, hasMasterResume: () => opts.resume, lastDiscoveryStartedAt: () => last }),
  });
  const handlers: IpcHandlers = {};
  registerSetupHandlers(handlers, { settings, now: () => clock.now() });
  const finish = () => (handlers['app.finishSetup'] as unknown as (i: undefined, c: unknown) => unknown)(undefined, {});
  return { clock, settings, calls, scheduler, finish };
}

describe('B4-01: Finish setup arms the schedule', () => {
  it('before Finish (no first search): no catch-up and no scheduled run all day', () => {
    const r = rig({ resume: true });
    r.scheduler.start();
    r.clock.advanceTo(at(18, 8));
    r.scheduler.check();
    expect(r.calls).toEqual([]);
  });

  it('Finish without a first search: the missed slot is caught up within 15 min, then the schedule runs', () => {
    const r = rig({ resume: true });
    r.scheduler.start();
    r.clock.advanceTo(at(17, 10, 5));
    expect(r.finish()).toEqual({ ok: true });
    const finishedAt = r.settings.get().onboarding.finishedAt;
    expect(finishedAt).not.toBeNull();
    r.clock.advanceTo(at(17, 10, 21));
    expect(r.calls).toEqual(['catch_up']);
    r.clock.advanceTo(at(17, 17, 1));
    expect(r.calls).toEqual(['catch_up', 'schedule']);
    r.clock.advanceTo(at(17, 18));
    r.finish();
    expect(r.settings.get().onboarding.finishedAt).toBe(finishedAt);
  });

  it('no master resume: nothing runs even after Finish', () => {
    const r = rig({ resume: false });
    r.scheduler.start();
    r.finish();
    r.clock.advanceTo(at(18, 18));
    r.scheduler.check();
    expect(r.calls).toEqual([]);
  });
});
