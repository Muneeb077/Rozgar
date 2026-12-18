/**
 * M5-3: the careers-page change watcher (change alerts only: no AI, no job is ever created).
 *
 * A run checks the due `page` companies (never-checked first, then oldest check first; unreachable
 * pages once a week), within a budget of 30 minutes or 1,500 pages; the next run continues where it
 * stopped, because the pages it did not reach are still the oldest. Requests: at most 6 at a time,
 * per host one at a time with 2 s between requests, `Retry-After` respected.
 *
 * Per page: the first successful check stores the baseline (no alert). Later checks compare lines:
 * new lines that mention tech roles become one alert (merged into an undismissed alert of the same
 * company younger than 24 h). Never stores raw HTML. Five failures in a row make a page
 * `unreachable`; any success resets the count. At the end of a run with new alerts, one app notice.
 * Logs carry the host and the status only.
 */
import { WATCH_ALERT_MAX_LINES, type Settings, type WatchStatus, type WatchStatusReason } from '../../shared/contracts';
import { isImportReviewReason } from '../watchlist/reasons';
import type { Logger } from '../log/logger';
import type { WatchlistRepos, WatchPageState } from '../repos/watchlist';
import { addedLines, linesHash, mergeAlertLines, techLines, withinMergeWindow } from './diff';
import { extractPage, looksLikeJavaScriptShell, type BoardSuggestion } from './extract';
import { fetchCareersPage, pruneRobotsCache, type FetchOutcome, type WatcherHttp } from './fetch';
import { DEFAULT_HOST_SPACING_MS, HostGate, isNeverFetchHost } from './hosts';
import { createTechMatcher, type TechMatcher } from './keywords';
import type { PageCandidate, WatcherStore } from './store';

/** Failures in a row that make a page `unreachable`. */
export const UNREACHABLE_AFTER_FAILURES = 5;
/** App notice ids of the watcher start with this (`watchlist_alerts:<run end>`). */
export const WATCHER_NOTICE_PREFIX = 'watchlist_alerts';

export interface WatcherLimits {
  /** Pages per run. */
  maxPages: number;
  /** Time per run. */
  maxRunMs: number;
  /** Requests in flight at once. */
  concurrency: number;
  /** Minimum time between two requests to one host. */
  hostSpacingMs: number;
  /** A `Retry-After` up to this long is waited for once within the run; longer ones skip the host. */
  maxRetryWaitMs: number;
  /** Wait after a 429 without `Retry-After`. */
  defaultRetryMs: number;
}

export const DEFAULT_WATCHER_LIMITS: WatcherLimits = {
  maxPages: 1500,
  maxRunMs: 30 * 60_000,
  concurrency: 6,
  hostSpacingMs: DEFAULT_HOST_SPACING_MS,
  maxRetryWaitMs: 60_000,
  defaultRetryMs: 60_000,
};

export type WatcherTrigger = 'schedule' | 'catch_up' | 'manual';

export interface WatcherRunSummary {
  trigger: WatcherTrigger;
  startedAt: string;
  finishedAt: string;
  /** Pages that got an answer (or a review outcome). */
  checked: number;
  /** Companies whose alert was created or extended in this run. */
  alerted: number;
  baselines: number;
  failures: number;
  reviews: number;
  /** Pages left for the next run (budget) or skipped (long Retry-After). */
  deferred: number;
  stoppedBy: 'done' | 'budget' | 'cancelled';
}

export interface WatcherNotices {
  raise(id: string, kind: 'info', message: string): void;
  resolve(idOrPrefix: string): void;
}

export interface WatcherDeps {
  store: WatcherStore;
  repos: Pick<WatchlistRepos, 'pages' | 'alerts' | 'robots'>;
  /** The watcher's client: per request it allows only the page's host (and its www twin). */
  http: WatcherHttp;
  settings: { get(): Settings };
  notices?: WatcherNotices;
  log?: Logger;
  now?: () => Date;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  limits?: Partial<WatcherLimits>;
  /** Called after every finished run (e.g. the renderer badge refresh). */
  onRunFinished?: (summary: WatcherRunSummary) => void;
}

export interface WatcherStartOptions {
  /** Check only this company (ignores the unreachable back-off). */
  companyId?: number;
}

export interface WatcherService {
  /** Starts a run unless one is in progress (or the company is not a watched page). */
  start(trigger: WatcherTrigger, options?: WatcherStartOptions): { started: boolean };
  /** Like `start`, but resolves with the summary (null when nothing started). */
  run(trigger: WatcherTrigger, options?: WatcherStartOptions): Promise<WatcherRunSummary | null>;
  isRunning(): boolean;
  /** Cancels the run in progress; true if one was running. */
  cancel(): boolean;
  /**
   * The last finished full run; before one in this process, the newest page check as it was before
   * any one-company check of this process (a restart). Null before any. A one-company "Check now" is
   * not a run here (B5-A08: it must not postpone the scheduled run).
   */
  lastRunAt(): string | null;
  /** When the last full run (not a one-company check) started in this process, for the scheduler. */
  lastStartedAt(): string | null;
}

/** The notice text: "N careers pages have new tech mentions". */
export function watcherNoticeMessage(pages: number): string {
  return pages === 1 ? '1 careers page has new tech mentions' : `${pages} careers pages have new tech mentions`;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('aborted'));
      return;
    }
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    function onAbort() {
      clearTimeout(t);
      reject(new Error('aborted'));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** The `https:` URL the watcher fetches for a stored link (`http:` links are upgraded). */
export function fetchUrlOf(careersUrl: string): { url: string; host: string; upgraded: boolean } | null {
  let u: URL;
  try {
    u = new URL(careersUrl);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const upgraded = u.protocol === 'http:';
  if (upgraded) {
    u.protocol = 'https:';
    u.port = '';
  }
  u.hash = '';
  return { url: u.href, host: u.hostname.toLowerCase(), upgraded };
}

interface QueueItem {
  candidate: PageCandidate;
  url: string;
  host: string;
  upgraded: boolean;
  retries: number;
}

interface RunCounters {
  checked: number;
  alerted: number;
  baselines: number;
  failures: number;
  reviews: number;
  deferred: number;
}

export function createWatcherService(deps: WatcherDeps): WatcherService {
  const limits: WatcherLimits = { ...DEFAULT_WATCHER_LIMITS, ...deps.limits };
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? defaultSleep;
  const log = deps.log?.child('watcher');
  const { store, repos } = deps;

  let running: { controller: AbortController; done: Promise<WatcherRunSummary> } | null = null;
  let lastFinished: string | null = null;
  let lastStarted: string | null = null;
  /** `store.lastCheckedAt()` before this process checked any page (read once, on first need). */
  let restartFallback: { at: string | null } | null = null;
  function readRestartFallback(): string | null {
    if (restartFallback === null) {
      try {
        restartFallback = { at: store.lastCheckedAt() };
      } catch {
        return null;
      }
    }
    return restartFallback.at;
  }

  // -- per-page result handling -----------------------------------------------------------------

  function statusAfterSuccess(lines: readonly string[], suggestion: BoardSuggestion | null): { status: WatchStatus; reason: WatchStatusReason | null } {
    if (suggestion === null && looksLikeJavaScriptShell(lines)) return { status: 'needs_review', reason: 'needs_javascript' };
    return { status: 'ok', reason: null };
  }

  function suggestionFields(s: BoardSuggestion | null | undefined): Partial<WatchPageState> {
    return s ? { suggestedAts: s.atsType, suggestedSlug: s.slug, suggestedRef: s.ref } : {};
  }

  function storedSuggestion(state: WatchPageState | null): BoardSuggestion | null {
    return state?.suggestedAts && state.suggestedSlug ? { atsType: state.suggestedAts, slug: state.suggestedSlug, ref: state.suggestedRef } : null;
  }

  /**
   * Writes the alert for new tech lines. An undismissed alert of the company raised less than 24 h ago
   * (counted from when it was first raised, B5-A06: the window does not slide) takes the new lines,
   * unless the merged alert would hold more than 10 lines: then a new alert starts, so no unread line
   * is dropped. Returns true if written.
   */
  function recordAlert(item: QueueItem, lines: readonly string[], at: Date): boolean {
    if (lines.length === 0) return false;
    const open = repos.alerts.latestOpen(item.candidate.companyId);
    if (open && withinMergeWindow(open.detectedAt, at)) {
      const fresh = mergeAlertLines(lines).filter((l) => !open.lines.includes(l));
      if (fresh.length === 0) return false;
      if (open.lines.length + fresh.length <= WATCH_ALERT_MAX_LINES) {
        repos.alerts.update(open.id, { detectedAt: open.detectedAt, lines: mergeAlertLines(fresh, open.lines) });
        return true;
      }
      repos.alerts.insert({ companyId: item.candidate.companyId, url: item.candidate.careersUrl, detectedAt: at.toISOString(), lines: fresh });
      return true;
    }
    repos.alerts.insert({ companyId: item.candidate.companyId, url: item.candidate.careersUrl, detectedAt: at.toISOString(), lines: mergeAlertLines(lines) });
    return true;
  }

  /**
   * Sets the status after a check, except over a review reason the user decided on at import
   * (`shared_link`, `not_a_careers_page`, ...): only watcher-set reasons are the watcher's to change
   * (B5-A05). The user clears an import reason by saving the link again (`watchlist.update`).
   */
  function setWatchStatus(item: QueueItem, status: WatchStatus, reason: WatchStatusReason | null): void {
    if (isImportReviewReason(item.candidate.watchStatusReason)) return;
    store.setStatus(item.candidate.companyId, status, reason);
  }

  function applyOutcome(item: QueueItem, state: WatchPageState | null, outcome: FetchOutcome, matcher: TechMatcher, counters: RunCounters): void {
    const id = item.candidate.companyId;
    const at = now();
    const checkedAt = at.toISOString();
    // A new careers link starts a new baseline.
    const baseline = state && state.url === item.url ? state : null;

    store.transaction(() => {
      if (state && !baseline) repos.pages.remove(id);
      switch (outcome.kind) {
        case 'review': {
          counters.reviews++;
          repos.pages.save(id, { url: item.url, lastCheckedAt: checkedAt, lastStatus: outcome.status, ...suggestionFields(outcome.suggestion) });
          setWatchStatus(item, 'needs_review', outcome.reason);
          return;
        }
        case 'failure': {
          counters.failures++;
          const failures = (baseline?.consecutiveFailures ?? 0) + 1;
          repos.pages.save(id, { url: item.url, lastCheckedAt: checkedAt, lastStatus: outcome.status, consecutiveFailures: failures });
          if (failures >= UNREACHABLE_AFTER_FAILURES) setWatchStatus(item, 'unreachable', outcome.reason);
          else if (outcome.reason !== 'http_error') setWatchStatus(item, 'needs_review', outcome.reason);
          return;
        }
        case 'not_modified': {
          if (!baseline?.lines) {
            // A 304 without a stored page (validators of another URL): count it as a failed check.
            counters.failures++;
            const failures = (baseline?.consecutiveFailures ?? 0) + 1;
            repos.pages.save(id, { url: item.url, lastCheckedAt: checkedAt, lastStatus: 304, consecutiveFailures: failures, etag: null, lastModified: null });
            if (failures >= UNREACHABLE_AFTER_FAILURES) setWatchStatus(item, 'unreachable', 'http_error');
            return;
          }
          counters.checked++;
          repos.pages.save(id, { url: item.url, lastCheckedAt: checkedAt, lastStatus: 304, consecutiveFailures: 0 });
          const s = statusAfterSuccess(baseline.lines, storedSuggestion(baseline));
          setWatchStatus(item, s.status, s.reason);
          return;
        }
        case 'ok': {
          counters.checked++;
          const page = extractPage(outcome.html, item.url);
          const hash = linesHash(page.lines);
          if (!baseline?.lines) {
            counters.baselines++;
          } else if (hash !== baseline.contentHash) {
            const tech = techLines(addedLines(baseline.lines, page.lines), matcher);
            if (recordAlert(item, tech, at)) counters.alerted++;
          }
          repos.pages.save(id, {
            url: item.url,
            etag: outcome.etag,
            lastModified: outcome.lastModified,
            contentHash: hash,
            lines: page.lines,
            lastCheckedAt: checkedAt,
            lastStatus: outcome.status,
            consecutiveFailures: 0,
            ...suggestionFields(page.suggestion),
          });
          const s = statusAfterSuccess(page.lines, page.suggestion ?? storedSuggestion(baseline));
          setWatchStatus(item, s.status, s.reason);
          return;
        }
        case 'retry_later':
        case 'cancelled':
          return;
      }
    });
  }

  // -- the run -----------------------------------------------------------------------------------

  async function execute(trigger: WatcherTrigger, candidates: PageCandidate[], controller: AbortController, full: boolean): Promise<WatcherRunSummary> {
    const signal = controller.signal;
    const startedAt = now();
    const startedMs = startedAt.getTime();
    pruneRobotsCache(repos.robots, startedAt); // B5-B07
    const counters: RunCounters = { checked: 0, alerted: 0, baselines: 0, failures: 0, reviews: 0, deferred: 0 };
    const matcher = createTechMatcher(deps.settings.get().watchlist.extraKeywords);
    const gate = new HostGate({ now: () => now().getTime(), sleep }, limits.hostSpacingMs);
    const states = repos.pages.getMany(candidates.map((c) => c.companyId));
    const queue: QueueItem[] = [];
    for (const candidate of candidates) {
      const target = fetchUrlOf(candidate.careersUrl);
      if (!target) continue;
      if (isNeverFetchHost(target.host)) {
        // Job aggregators and LinkedIn are never fetched (M5 user decision).
        store.transaction(() => {
          repos.pages.save(candidate.companyId, { url: target.url, lastCheckedAt: startedAt.toISOString() });
          store.setStatus(candidate.companyId, 'needs_review', 'job_aggregator');
        });
        counters.reviews++;
        continue;
      }
      queue.push({ candidate, ...target, retries: 0 });
    }
    let stoppedBy = 'done' as WatcherRunSummary['stoppedBy'];
    let releaseWaiters: Array<() => void> = [];
    const notifyRelease = () => {
      const waiters = releaseWaiters;
      releaseWaiters = [];
      for (const w of waiters) w();
    };

    const overBudget = () => now().getTime() - startedMs >= limits.maxRunMs;

    /** The next page whose host is free and ready; drops pages of hosts deferred beyond the wait limit. */
    function pick(): QueueItem | null | 'wait' {
      const t = now().getTime();
      let any = false;
      for (let i = 0; i < queue.length; i++) {
        const item = queue[i]!;
        if (gate.readyAt(item.host) - t > limits.maxRetryWaitMs) {
          queue.splice(i--, 1);
          counters.deferred++;
          continue;
        }
        any = true;
        if (gate.isBusy(item.host) || gate.readyAt(item.host) > t) continue;
        queue.splice(i, 1);
        return item;
      }
      return any ? 'wait' : null;
    }

    async function waitForWork(): Promise<void> {
      const t = now().getTime();
      let soonest = Number.POSITIVE_INFINITY;
      for (const item of queue) if (!gate.isBusy(item.host)) soonest = Math.min(soonest, gate.readyAt(item.host) - t);
      const released = new Promise<void>((resolve) => releaseWaiters.push(resolve));
      if (Number.isFinite(soonest)) await Promise.race([sleep(Math.max(1, soonest), signal), released]);
      else await released;
    }

    async function processItem(item: QueueItem): Promise<void> {
      const state = states.get(item.candidate.companyId) ?? null;
      const outcome = await fetchCareersPage(
        { http: deps.http, gate, robots: repos.robots, now, signal },
        { url: item.url, upgradedFromHttp: item.upgraded, etag: state?.url === item.url ? state.etag : null, lastModified: state?.url === item.url ? state.lastModified : null },
      );
      log?.debug('careers page checked', { host: item.host, outcome: outcome.kind, status: 'status' in outcome ? outcome.status : null });
      if (outcome.kind === 'cancelled') return;
      if (outcome.kind === 'retry_later') {
        const waitMs = outcome.retryAfterMs ?? limits.defaultRetryMs;
        gate.deferUntil(item.host, now().getTime() + waitMs);
        if (item.retries < 1 && waitMs <= limits.maxRetryWaitMs) queue.push({ ...item, retries: item.retries + 1 });
        else counters.deferred++;
        return;
      }
      if (outcome.kind === 'review' && outcome.reason === 'redirects_elsewhere') {
        log?.info('careers page redirects to another host', { host: item.host, to: outcome.redirectHost ?? null });
      }
      applyOutcome(item, state, outcome, matcher, counters);
    }

    async function worker(): Promise<void> {
      for (;;) {
        if (signal.aborted) return;
        if (overBudget()) {
          if (queue.length > 0) stoppedBy = 'budget';
          return;
        }
        const next = pick();
        if (next === null) return;
        if (next === 'wait') {
          try {
            await waitForWork();
          } catch {
            return;
          }
          continue;
        }
        gate.claim(next.host);
        try {
          await processItem(next);
        } catch (err) {
          if (!signal.aborted) log?.warn('careers page check failed', { host: next.host, error: err });
        } finally {
          gate.release(next.host);
          notifyRelease();
        }
      }
    }

    await Promise.all(Array.from({ length: Math.max(1, limits.concurrency) }, () => worker()));
    if (signal.aborted) stoppedBy = 'cancelled';
    if (stoppedBy === 'budget') counters.deferred += queue.length;
    const finishedAt = now().toISOString();
    const summary: WatcherRunSummary = { trigger, startedAt: startedAt.toISOString(), finishedAt, stoppedBy, ...counters };
    if (stoppedBy !== 'cancelled') {
      if (full) lastFinished = finishedAt;
      if (counters.alerted > 0 && deps.notices) {
        try {
          deps.notices.resolve(`${WATCHER_NOTICE_PREFIX}:*`);
          deps.notices.raise(`${WATCHER_NOTICE_PREFIX}:${finishedAt}`, 'info', watcherNoticeMessage(counters.alerted));
        } catch (err) {
          log?.warn('watcher notice not saved', { error: err });
        }
      }
    }
    log?.info('watcher run finished', {
      trigger,
      stoppedBy,
      checked: counters.checked,
      alerted: counters.alerted,
      failures: counters.failures,
      reviews: counters.reviews,
      deferred: counters.deferred,
    });
    try {
      deps.onRunFinished?.(summary);
    } catch {
      // A listener never breaks the watcher.
    }
    return summary;
  }

  function begin(trigger: WatcherTrigger, options: WatcherStartOptions = {}): Promise<WatcherRunSummary> | null {
    if (running) return null;
    let candidates: PageCandidate[];
    try {
      if (options.companyId !== undefined) {
        const one = store.pageCandidate(options.companyId);
        if (!one) return null;
        candidates = [one];
      } else {
        candidates = store.duePages(now(), limits.maxPages);
      }
    } catch (err) {
      log?.error('watcher could not read the watchlist', { error: err });
      return null;
    }
    const controller = new AbortController();
    const full = options.companyId === undefined;
    // Before this process writes a page check, remember the newest one from before (restart fallback).
    readRestartFallback();
    if (full) lastStarted = now().toISOString();
    log?.info('watcher run started', { trigger, pages: candidates.length });
    const done = execute(trigger, candidates, controller, full).finally(() => {
      running = null;
    });
    running = { controller, done };
    return done;
  }

  return {
    start(trigger, options) {
      const done = begin(trigger, options);
      if (!done) return { started: false };
      done.catch((err: unknown) => log?.error('watcher run failed', { error: err }));
      return { started: true };
    },
    async run(trigger, options) {
      const done = begin(trigger, options);
      return done ? await done : null;
    },
    isRunning: () => running !== null,
    cancel() {
      if (!running) return false;
      running.controller.abort();
      return true;
    },
    lastRunAt() {
      return lastFinished ?? readRestartFallback();
    },
    lastStartedAt: () => lastStarted,
  };
}
