/**
 * Who owns a watchlist review reason (B5-A05).
 *
 * The careers-page watcher sets the reasons below from what a fetch answered, and a later successful
 * check clears them. Every other reason (`shared_link`, `not_a_careers_page`, `no_link`,
 * `job_aggregator`, and any reason the importer adds later) is a decision about which company the link
 * belongs to: the import sets it, the watcher never changes it, and only the user clears it by saving
 * the link again (`watchlist.update`).
 */
import type { WatchStatusReason } from '../../shared/contracts';

export const WATCHER_REVIEW_REASONS: ReadonlySet<string> = new Set<string>([
  'redirects_elsewhere',
  'robots_disallowed',
  'no_https',
  'needs_javascript',
  'too_large',
  'not_html',
  'http_error',
  'unreachable',
]);

/** True for a reason the import (or the user) set, which a page check must not clear. */
export function isImportReviewReason(reason: WatchStatusReason | null | undefined): boolean {
  return reason !== null && reason !== undefined && !WATCHER_REVIEW_REASONS.has(reason);
}
