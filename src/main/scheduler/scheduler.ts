/**
 * Discovery scheduler (SYSTEM_DESIGN §2 "Scheduler", §7 "Laptop asleep at scheduled time"): runs at
 * up to two user-set local times a day, catches up a missed slot on start and on wake, never overlaps
 * runs (in-process check + the DB run lock), and can cancel the run in progress.
 *
 * Electron APIs are injected (`powerMonitor`, timers) so tests drive it with a fake clock. Timers are
 * capped at `maxTimerMs`: a long wait is split, and each wake-up re-reads the clock, so a sleep or a
 * clock change can delay a run by at most that much even without a `resume` event.
 */
import type { Settings } from '../../shared/contracts';
import type { Logger } from '../log/logger';
import type { DiscoveryService, RunTrigger } from '../discovery/service';

export interface SchedulerClock {
  now(): Date;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** The subset of Electron's `powerMonitor` the scheduler uses. */
export interface PowerMonitorLike {
  on(event: 'resume' | 'unlock-screen', listener: () => void): unknown;
  removeListener(event: 'resume' | 'unlock-screen', listener: () => void): unknown;
}

export interface SchedulerDeps {
  discovery: Pick<DiscoveryService, 'start' | 'cancel' | 'isRunning' | 'lastStartedAt'>;
  settings: { get(): Settings; onChange?(listener: (s: Settings) => void): () => void };
  clock?: SchedulerClock;
  powerMonitor?: PowerMonitorLike;
  log?: Logger;
  /** Longest single timer (default 15 min). */
  maxTimerMs?: number;
  /** A slot older than this is not caught up (default 24 h: at most one catch-up run). */
  catchUpWindowMs?: number;
  /** A timer firing later than this after its slot counts as `catch_up` (default 5 min). */
  onTimeToleranceMs?: number;
  /**
   * B3-A04: false while the first-run setup is not finished; no scheduled or catch-up run starts
   * until then (manual runs still do). Re-checked on every timer, wake and `check()`.
   */
  ready?: () => boolean;
}

export interface Scheduler {
  /** Arms the timer and catches up a missed slot right away. */
  start(): void;
  /** Clears timers and listeners, cancels a run in progress. */
  stop(): void;
  /** `discovery.runNow`: a manual run unless one is already running. */
  runNow(): { started: boolean; runId: string | null };
  cancel(): boolean;
  nextRunAt(): string | null;
  /** Runs a due slot now (also called on wake); then re-arms. */
  check(): void;
}

const realClock: SchedulerClock = {
  now: () => new Date(),
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return t;
  },
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/** Local-time slots (`HH:MM`) of the day containing `day`, ascending. */
export function slotsOn(day: Date, times: readonly string[]): Date[] {
  return times
    .map((t) => {
      const [h, m] = t.split(':').map(Number) as [number, number];
      return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m, 0, 0);
    })
    .sort((a, b) => a.getTime() - b.getTime());
}

function shiftDays(d: Date, days: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, 12);
}

/** Latest slot at or before `now` (today or yesterday), or null without schedule times. */
export function previousSlot(now: Date, times: readonly string[]): Date | null {
  const all = [...slotsOn(shiftDays(now, -1), times), ...slotsOn(now, times)].filter((s) => s.getTime() <= now.getTime());
  return all.at(-1) ?? null;
}

/** Earliest slot after `now` (today or tomorrow), or null without schedule times. */
export function nextSlot(now: Date, times: readonly string[]): Date | null {
  return [...slotsOn(now, times), ...slotsOn(shiftDays(now, 1), times)].find((s) => s.getTime() > now.getTime()) ?? null;
}

export function createScheduler(deps: SchedulerDeps): Scheduler {
  const clock = deps.clock ?? realClock;
  const maxTimerMs = deps.maxTimerMs ?? 15 * 60_000;
  const catchUpWindowMs = deps.catchUpWindowMs ?? 24 * 3_600_000;
  const toleranceMs = deps.onTimeToleranceMs ?? 5 * 60_000;
  let timer: unknown = null;
  let started = false;
  /** A slot that passed while a run was already in progress counts as served by that run. */
  let servedSlot = 0;
  let unsubscribe: (() => void) | null = null;

  const times = () => deps.settings.get().discovery.scheduleTimes;

  function launch(trigger: RunTrigger): { started: boolean; runId: string | null } {
    try {
      const r = deps.discovery.start(trigger);
      if (r.started) deps.log?.info('discovery run started', { trigger, runId: r.runId });
      return { started: r.started, runId: r.runId };
    } catch (err) {
      deps.log?.error('discovery run could not start', { trigger, error: err });
      return { started: false, runId: null };
    }
  }

  function due(now: Date): { slot: Date; trigger: RunTrigger } | null {
    const slot = previousSlot(now, times());
    if (!slot || now.getTime() - slot.getTime() > catchUpWindowMs) return null;
    const last = deps.discovery.lastStartedAt();
    const lastMs = last === null ? Number.NEGATIVE_INFINITY : Date.parse(last);
    if (Math.max(lastMs, servedSlot) >= slot.getTime()) return null;
    return { slot, trigger: now.getTime() - slot.getTime() <= toleranceMs ? 'schedule' : 'catch_up' };
  }

  function isReady(): boolean {
    try {
      return deps.ready ? deps.ready() : true;
    } catch {
      return false;
    }
  }

  function runDue(fromTimer: boolean): void {
    if (!isReady()) return;
    const now = clock.now();
    const d = due(now);
    if (!d) return;
    if (deps.discovery.isRunning()) {
      servedSlot = d.slot.getTime();
      return;
    }
    const r = launch(fromTimer ? d.trigger : 'catch_up');
    // Another process/run holds the lock: that run serves the slot.
    if (!r.started) servedSlot = d.slot.getTime();
  }

  function arm(): void {
    if (timer !== null) clock.clearTimeout(timer);
    timer = null;
    if (!started) return;
    const now = clock.now();
    const next = nextSlot(now, times());
    if (!next) return;
    const delay = Math.max(0, Math.min(next.getTime() - now.getTime(), maxTimerMs));
    timer = clock.setTimeout(() => {
      timer = null;
      runDue(true);
      arm();
    }, delay);
  }

  const onWake = () => {
    if (!started) return;
    runDue(false);
    arm();
  };

  return {
    start() {
      if (started) return;
      started = true;
      deps.powerMonitor?.on('resume', onWake);
      deps.powerMonitor?.on('unlock-screen', onWake);
      unsubscribe = deps.settings.onChange?.(() => arm()) ?? null;
      runDue(false);
      arm();
    },
    stop() {
      started = false;
      if (timer !== null) clock.clearTimeout(timer);
      timer = null;
      deps.powerMonitor?.removeListener('resume', onWake);
      deps.powerMonitor?.removeListener('unlock-screen', onWake);
      unsubscribe?.();
      unsubscribe = null;
      deps.discovery.cancel();
    },
    runNow: () => launch('manual'),
    cancel: () => deps.discovery.cancel(),
    nextRunAt() {
      if (!started) return null;
      return nextSlot(clock.now(), times())?.toISOString() ?? null;
    },
    check: onWake,
  };
}
