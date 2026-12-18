export { createWatcherHttpClient, type WatcherClientOptions } from './client';
export { addedLines, ALERT_MERGE_WINDOW_MS, linesHash, mergeAlertLines, techLines, withinMergeWindow } from './diff';
export { extractPage, findBoardHint, looksLikeJavaScriptShell, visibleText, type BoardSuggestion, type ExtractedPage } from './extract';
export { fetchCareersPage, redirectVisibleTransport, REDIRECT_LOCATION_HEADER, type FetchOutcome, type WatcherHttp } from './fetch';
export { HostGate, isNeverFetchHost, isSameSite, twinHost } from './hosts';
export { createTechMatcher, TECH_KEYWORDS, type TechMatcher } from './keywords';
export { isPathAllowed, parseRobotsTxt, type RobotsRuleSet } from './robots';
export { createWatcherScheduler, type WatcherScheduler, type WatcherSchedulerDeps } from './schedule';
export {
  createWatcherService,
  DEFAULT_WATCHER_LIMITS,
  fetchUrlOf,
  UNREACHABLE_AFTER_FAILURES,
  WATCHER_NOTICE_PREFIX,
  watcherNoticeMessage,
  type WatcherDeps,
  type WatcherLimits,
  type WatcherRunSummary,
  type WatcherService,
  type WatcherTrigger,
} from './service';
export { createWatcherStore, UNREACHABLE_RECHECK_MS, type PageCandidate, type WatcherStore } from './store';
