/**
 * M5-3: when the careers-page watcher runs by itself. Every `settings.watchlist.pageCheckIntervalHours`
 * (default 24) while `pageChecksEnabled` is on, and never before the first-run setup is finished
 * (B3-A04, the same gate as discovery). A run that was due while the laptop slept runs on wake
 * (`resume` / `unlock-screen`) or at the next timer; timers are capped at 15 minutes so a sleep or a
 * clock change delays a run by at most that much. A run in progress is never doubled.
 */
import type { Settings } from '../../shared/contracts';
import type { Logger } from '../log/logger';
import type { PowerMonitorLike, SchedulerClock } from '../scheduler/scheduler';
import type { WatcherService } from './service';

export interface WatcherSchedulerDeps {
  watcher: Pick<WatcherService, 'start' | 'isRunning' | 'cancel' | 'lastRunAt' | 'lastStartedAt'>;
  settings: { get(): Settings; onChange?(listener: (s: Settings) => void): () => void };
  /** False until the first-run setup is finished. */
  ready?: () => boolean;
  clock?: SchedulerClock;
  powerMonitor?: PowerMonitorLike;
  log?: Logger;
  /** Longest single timer (default 15 min). */
  maxTimerMs?: number;
}

export interface WatcherScheduler {
  start(): void;
  /** Clears timers and listeners and cancels a run in progress. */
  stop(): void;
  /** Starts a run now if one is due (also called on wake); then re-arms. */
  check(): void;
  /** When the next scheduled run is due (null when off or not started). */
  nextRunAt(): string | null;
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

export function createWatcherScheduler(deps: WatcherSchedulerDeps): WatcherScheduler {
  const clock = deps.clock ?? realClock;
  const maxTimerMs = deps.maxTimerMs ?? 15 * 60_000;
  let started = false;
  let timer: unknown = null;
  let unsubscribe: (() => void) | null = null;

  const intervalMs = () => deps.settings.get().watchlist.pageCheckIntervalHours * 3_600_000;
  const enabled = () => deps.settings.get().watchlist.pageChecksEnabled;

  /** The last full run's start in this process; after a restart, the last run / newest page check. */
  function lastMs(): number {
    const last = deps.watcher.lastStartedAt() ?? deps.watcher.lastRunAt();
    const ms = last === null ? Number.NaN : Date.parse(last);
    return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
  }

  function dueAt(): number {
    return lastMs() + intervalMs();
  }

  function isReady(): boolean {
    try {
      return deps.ready ? deps.ready() : true;
    } catch {
      return false;
    }
  }

  function runDue(): void {
    if (!started || !enabled() || !isReady() || deps.watcher.isRunning()) return;
    const now = clock.now().getTime();
    if (now < dueAt()) return;
    const trigger = now - dueAt() > maxTimerMs ? 'catch_up' : 'schedule';
    try {
      const r = deps.watcher.start(trigger);
      if (r.started) deps.log?.info('careers-page check started', { trigger });
    } catch (err) {
      deps.log?.error('careers-page check could not start', { error: err });
    }
  }

  function arm(): void {
    if (timer !== null) clock.clearTimeout(timer);
    timer = null;
    if (!started) return;
    const wait = Math.max(0, dueAt() - clock.now().getTime());
    // Not yet due: wake when it is (at the latest after `maxTimerMs`). Due but switched off, setup not
    // finished or a run in progress: look again after `maxTimerMs` (B5-A09: never a 1 s loop). The
    // settings listener and wake events re-arm sooner when the switch is turned on.
    const blocked = !enabled() || !isReady() || deps.watcher.isRunning();
    const due = !Number.isFinite(wait) || wait === 0;
    const delay = due && blocked ? maxTimerMs : Math.min(Number.isFinite(wait) ? wait : 0, maxTimerMs);
    timer = clock.setTimeout(() => {
      timer = null;
      runDue();
      arm();
    }, Math.max(delay, 1_000));
  }

  const onWake = () => {
    if (!started) return;
    runDue();
    arm();
  };

  return {
    start() {
      if (started) return;
      started = true;
      deps.powerMonitor?.on('resume', onWake);
      deps.powerMonitor?.on('unlock-screen', onWake);
      unsubscribe = deps.settings.onChange?.(() => arm()) ?? null;
      runDue();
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
      deps.watcher.cancel();
    },
    check: onWake,
    nextRunAt() {
      if (!started || !enabled()) return null;
      const at = dueAt();
      return Number.isFinite(at) ? new Date(Math.max(at, clock.now().getTime())).toISOString() : clock.now().toISOString();
    },
  };
}
