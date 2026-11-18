/**
 * Artifact retention (SECURITY §4.1, M4-1): generated files of an application — resume and
 * cover-letter PDFs, `.tex`, the letter text, anything else written per application — live in
 * `<artifactsDir>/<applicationId>/<revision>/`. Files older than `settings.data.artifactRetentionDays`
 * (default 90) are deleted at start-up (after the services start) and once a day.
 *
 * Never deleted:
 * - anything outside the artifacts directory: the DB, the master resume / content pool, `Tracker.xlsx`
 *   (all elsewhere) — the sweep only looks at `<artifactsDir>/<numeric id>/...`;
 * - the files of an application that is still in progress (`prepared` — approved or not — or
 *   `filled`) and changed within the limit (its *last* change, `application.updated_at`);
 * - anything reached through a symlink: entries are read with `lstat`, symlinks are skipped (never
 *   followed and never removed), and a symlinked artifacts directory is not swept at all.
 *
 * The application's DB rows stay; `applications.openArtifact` then says the file was removed after N
 * days. Nothing is created here, so owner-only permissions of what remains are untouched. Electron and
 * timers are injected; tests use a fake clock and temp dirs.
 */
import { lstatSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { ApplicationStatus } from '../../shared/contracts';
import { DEFAULT_ARTIFACT_RETENTION_DAYS, MAX_ARTIFACT_RETENTION_DAYS, MIN_ARTIFACT_RETENTION_DAYS } from '../../shared/contracts/settings';
import type { Logger } from '../log/logger';

export const DAY_MS = 86_400_000;

/** Statuses whose files are kept while the application changed within the limit. */
export const IN_PROGRESS_STATUSES: ReadonlySet<ApplicationStatus> = new Set<ApplicationStatus>(['prepared', 'filled']);

/** What the sweep needs to know about an application (from the `application` table). */
export interface RetentionApplication {
  status: ApplicationStatus;
  /** ISO time of the application's last change. */
  updatedAt: string;
}

export interface SweepOptions {
  artifactsDir: string;
  retentionDays: number;
  now: Date;
  /** The application with this id, or null when there is no such row. */
  lookup(applicationId: number): RetentionApplication | null;
}

export interface SweepReport {
  /** Files deleted. */
  removed: number;
  /** Applications whose files were all kept because they are in progress. */
  protectedApplications: number;
  /** Entries skipped because they are symlinks (never followed). */
  skippedLinks: number;
  /** Entries that could not be removed (in use, permissions). */
  failed: number;
}

/** Clamp to the contract's bounds; anything invalid falls back to the default. */
export function effectiveRetentionDays(days: number): number {
  if (!Number.isFinite(days)) return DEFAULT_ARTIFACT_RETENTION_DAYS;
  return Math.min(MAX_ARTIFACT_RETENTION_DAYS, Math.max(MIN_ARTIFACT_RETENTION_DAYS, Math.floor(days)));
}

/** True when something made at `at` is older than the retention limit at `now` (strictly older). */
export function isExpired(at: number, now: Date, retentionDays: number): boolean {
  return now.getTime() - at > effectiveRetentionDays(retentionDays) * DAY_MS;
}

function lstatOrNull(p: string) {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
}

function listOrEmpty(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** Deletes old files below `dir` (never following symlinks), then the directories left empty. */
function sweepTree(dir: string, opts: SweepOptions, report: SweepReport, depth: number): void {
  for (const name of listOrEmpty(dir)) {
    const p = join(dir, name);
    const st = lstatOrNull(p);
    if (!st) continue;
    if (st.isSymbolicLink()) {
      report.skippedLinks++;
      continue;
    }
    if (st.isDirectory()) {
      // Layout is `<app>/<revision>/<file>`; a little slack, but no unbounded recursion.
      if (depth < 4) sweepTree(p, opts, report, depth + 1);
      if (listOrEmpty(p).length === 0) {
        try {
          rmdirSync(p);
        } catch {
          // In use or not empty after all: leave it.
        }
      }
      continue;
    }
    if (!st.isFile()) continue;
    if (!isExpired(st.mtimeMs, opts.now, opts.retentionDays)) continue;
    try {
      unlinkSync(p);
      report.removed++;
    } catch {
      report.failed++;
    }
  }
}

/** One retention pass over the artifacts directory (synchronous; small directory trees). */
export function sweepArtifacts(opts: SweepOptions): SweepReport {
  const report: SweepReport = { removed: 0, protectedApplications: 0, skippedLinks: 0, failed: 0 };
  const root = lstatOrNull(opts.artifactsDir);
  // A missing or symlinked artifacts directory is not swept (the link could point anywhere).
  if (!root || !root.isDirectory()) {
    if (root?.isSymbolicLink()) report.skippedLinks++;
    return report;
  }
  for (const name of listOrEmpty(opts.artifactsDir)) {
    // Only per-application folders (`<numeric id>`); anything else is not Rozgar's generated output.
    if (!/^[1-9]\d{0,15}$/.test(name)) continue;
    const dir = join(opts.artifactsDir, name);
    const st = lstatOrNull(dir);
    if (!st) continue;
    if (st.isSymbolicLink()) {
      report.skippedLinks++;
      continue;
    }
    if (!st.isDirectory()) continue;
    const app = opts.lookup(Number(name));
    if (app && IN_PROGRESS_STATUSES.has(app.status)) {
      const changed = Date.parse(app.updatedAt);
      if (Number.isFinite(changed) && !isExpired(changed, opts.now, opts.retentionDays)) {
        report.protectedApplications++;
        continue;
      }
    }
    sweepTree(dir, opts, report, 1);
    if (listOrEmpty(dir).length === 0) {
      try {
        rmdirSync(dir);
      } catch {
        // Leave it.
      }
    }
  }
  return report;
}

export interface RetentionTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const realTimers: RetentionTimers = {
  setTimeout(fn, ms) {
    const t = setTimeout(fn, ms);
    t.unref?.();
    return t;
  },
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export interface RetentionDeps {
  artifactsDir: string;
  /** `settings.data.artifactRetentionDays`, read on every pass. */
  retentionDays(): number;
  lookup(applicationId: number): RetentionApplication | null;
  now?: () => Date;
  timers?: RetentionTimers;
  /** Time between passes (default one day). */
  intervalMs?: number;
  log?: Logger;
}

export interface Retention {
  /** Runs a pass now and then once per interval. */
  start(): void;
  /** Cancels the next pass (quit / wipe). */
  stop(): void;
  /** One pass now; null after `stop()` or when the pass failed. */
  runNow(): SweepReport | null;
}

export function createRetention(deps: RetentionDeps): Retention {
  const now = deps.now ?? (() => new Date());
  const timers = deps.timers ?? realTimers;
  const intervalMs = deps.intervalMs ?? DAY_MS;
  const log = deps.log?.child('retention');
  let timer: unknown = null;
  let stopped = false;

  function runNow(): SweepReport | null {
    if (stopped) return null;
    try {
      const retentionDays = effectiveRetentionDays(deps.retentionDays());
      const report = sweepArtifacts({ artifactsDir: deps.artifactsDir, retentionDays, now: now(), lookup: (id) => deps.lookup(id) });
      if (report.removed > 0 || report.failed > 0 || report.skippedLinks > 0) log?.info('old artifacts removed', { retentionDays, ...report });
      return report;
    } catch (err) {
      log?.warn('artifact retention pass failed', { error: err instanceof Error ? err.name : 'unknown' });
      return null;
    }
  }

  function arm(): void {
    if (stopped) return;
    timer = timers.setTimeout(() => {
      timer = null;
      runNow();
      arm();
    }, intervalMs);
  }

  return {
    start() {
      if (stopped || timer !== null) return;
      runNow();
      arm();
    },
    stop() {
      stopped = true;
      if (timer !== null) timers.clearTimeout(timer);
      timer = null;
    },
    runNow,
  };
}

/** The user-facing message for an artifact that retention removed. */
export function removedAfterMessage(label: string, retentionDays: number): string {
  const days = effectiveRetentionDays(retentionDays);
  return `The ${label} was removed after ${days} days (Settings → Data keeps generated files that long). Re-run Prepare to make a new one.`;
}
