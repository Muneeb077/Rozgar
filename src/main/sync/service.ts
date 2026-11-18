/**
 * Tracker sync (SYSTEM_DESIGN §3.4, M1 tracker notes): on each discovery run, on app focus and at
 * startup,
 *
 * 1. retry the tracker rows still pending for applied applications (the file was busy, re-saved as
 *    Numbers, corrupt or not configured when the user applied); SQLite stays the source of truth;
 * 2. read Tracker.xlsx read-only and apply the user's statuses (Interview, Rejected, …) to the
 *    applications whose `Rozgar ID` row they edited. Only applications already submitted change;
 *    unknown rows are ignored; a locked or missing file is skipped with a warning.
 *
 * One sync at a time (a call during a sync joins it); focus-triggered syncs are throttled. A focus
 * inside the throttle window schedules **one** trailing sync for when the window ends (B3-X02), so an
 * edit made in Excel shows up about 30 s after switching back; further focuses in the window join it,
 * and `dispose()` (quit / wipe) cancels it.
 */
import { TRACKER_STATUSES, type ApplicationStatus } from '../../shared/contracts';
import type { ApplicationRepo } from '../applications/repo';
import type { Logger } from '../log/logger';
import type { TrackerFailureReason, TrackerResult, TrackerService } from '../tracker';
import type { AppendAppliedResult, ReadStatusesResult } from '../tracker/service';

export type SyncTrigger = 'startup' | 'discovery' | 'focus' | 'manual';

export interface SyncReport {
  appended: number;
  /** Appends still pending afterwards. */
  pending: number;
  /** Applications whose status changed from the tracker. */
  updated: number;
  /** Failure reasons seen (user-facing messages are in the tracker results). */
  errors: { step: 'append' | 'read'; reason: TrackerFailureReason; message: string }[];
}

export interface TrackerSyncDeps {
  repo: Pick<ApplicationRepo, 'pendingTrackerAppends' | 'withTrackerRows' | 'setStatus'>;
  /** `ApplicationService.appendToTracker`. */
  appendToTracker(applicationId: number): Promise<TrackerResult<AppendAppliedResult> | null>;
  tracker: Pick<TrackerService, 'readStatuses'>;
  /** False while no tracker folder is chosen: the sync then does nothing (no warning per focus). */
  configured?: () => boolean;
  log?: Logger;
  now?: () => number;
  /** Minimum time between two focus-triggered syncs (default 30 s). */
  focusIntervalMs?: number;
  /** Timers for the trailing focus sync (tests). Real timers are `unref`'d. */
  timers?: { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(handle: unknown): void };
}

export interface TrackerSync {
  sync(trigger: SyncTrigger): Promise<SyncReport | null>;
  /** The last finished sync. */
  last(): SyncReport | null;
  /** M4-1 (B3-06): when a sync last read Tracker.xlsx successfully (ISO), or null. */
  lastSyncedAt(): string | null;
  /** Cancels a scheduled trailing sync; later calls do nothing (quit / wipe). */
  dispose(): void;
}

const realTimers = {
  setTimeout(fn: () => void, ms: number): unknown {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return t;
  },
  clearTimeout: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

const SUBMITTED: ReadonlySet<ApplicationStatus> = new Set(TRACKER_STATUSES);
/** Reasons that make every further append in this sync pointless. */
const STOP_REASONS: ReadonlySet<TrackerFailureReason> = new Set(['not_configured', 'folder_missing', 'busy', 'numbers_detected', 'corrupt', 'too_large', 'io_error']);

export function createTrackerSync(deps: TrackerSyncDeps): TrackerSync {
  const log = deps.log?.child('sync');
  const now = deps.now ?? Date.now;
  const focusInterval = deps.focusIntervalMs ?? 30_000;
  let running: Promise<SyncReport> | null = null;
  let lastAt = -Infinity;
  let lastReport: SyncReport | null = null;
  let lastSyncedAt: string | null = null;
  const timers = deps.timers ?? realTimers;
  let trailing: unknown = null;
  let disposed = false;

  async function run(): Promise<SyncReport> {
    const report: SyncReport = { appended: 0, pending: 0, updated: 0, errors: [] };
    if (deps.configured && !deps.configured()) {
      report.pending = deps.repo.pendingTrackerAppends().length;
      return report;
    }
    const pendingApps = deps.repo.pendingTrackerAppends();
    for (const app of pendingApps) {
      const res = await deps.appendToTracker(app.id);
      if (res === null) continue;
      if (res.ok) {
        report.appended++;
        continue;
      }
      report.errors.push({ step: 'append', reason: res.reason, message: res.message });
      if (STOP_REASONS.has(res.reason)) break;
    }
    report.pending = deps.repo.pendingTrackerAppends().length;

    const read: TrackerResult<ReadStatusesResult> = await deps.tracker.readStatuses();
    if (!read.ok) {
      if (read.reason !== 'not_configured') {
        report.errors.push({ step: 'read', reason: read.reason, message: read.message });
        log?.warn('tracker read skipped', { reason: read.reason });
      }
      return report;
    }
    lastSyncedAt = new Date(now()).toISOString();
    for (const row of deps.repo.withTrackerRows()) {
      const status = read.value.statuses.get(row.trackerRowId);
      if (status === undefined || status === row.status || !SUBMITTED.has(row.status)) continue;
      deps.repo.setStatus(row.id, status);
      report.updated++;
    }
    if (report.appended + report.updated > 0) log?.info('tracker synced', { appended: report.appended, updated: report.updated, pending: report.pending });
    return report;
  }

  function cancelTrailing(): void {
    if (trailing !== null) timers.clearTimeout(trailing);
    trailing = null;
  }

  /** B3-X02: one trailing sync when the throttle window ends (coalesced). */
  function scheduleTrailing(): void {
    if (trailing !== null || disposed) return;
    const wait = Math.max(0, lastAt + focusInterval - now());
    trailing = timers.setTimeout(() => {
      trailing = null;
      if (disposed) return;
      void api.sync('focus');
    }, wait);
  }

  const api: TrackerSync = {
    sync(trigger) {
      if (disposed) return Promise.resolve(null);
      if (running) {
        // A focus while a sync runs may come after the user's edit: read again once the window ends.
        if (trigger === 'focus') scheduleTrailing();
        return running;
      }
      if (trigger === 'focus' && now() - lastAt < focusInterval) {
        scheduleTrailing();
        return Promise.resolve(null);
      }
      cancelTrailing();
      lastAt = now();
      running = run()
        .then(
          (r) => {
            lastReport = r;
            return r;
          },
          (err: unknown) => {
            log?.error('tracker sync failed', { error: err instanceof Error ? err.name : 'unknown' });
            const r: SyncReport = { appended: 0, pending: 0, updated: 0, errors: [] };
            lastReport = r;
            return r;
          },
        )
        .finally(() => {
          running = null;
        });
      return running;
    },
    last: () => lastReport,
    lastSyncedAt: () => lastSyncedAt,
    dispose() {
      disposed = true;
      cancelTrailing();
    },
  };
  return api;
}
