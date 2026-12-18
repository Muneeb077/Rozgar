/**
 * M5-3: what changed on a careers page, and how a new alert merges into a recent one.
 * - `addedLines`: lines of the new check that were not on the stored page (exact set difference of
 *   the cleaned lines; the order of the new page is kept).
 * - `mergeAlertLines`: the newest lines first, then the alert's earlier ones, deduplicated, at most
 *   10 of at most 200 chars.
 */
import { createHash } from 'node:crypto';
import { WATCH_ALERT_MAX_LINE_CHARS, WATCH_ALERT_MAX_LINES } from '../../shared/contracts';
import type { TechMatcher } from './keywords';

/** An undismissed alert younger than this takes the new lines instead of a second alert. */
export const ALERT_MERGE_WINDOW_MS = 24 * 3_600_000;

export function linesHash(lines: readonly string[]): string {
  return createHash('sha256').update(lines.join('\n'), 'utf8').digest('hex');
}

export function addedLines(previous: readonly string[], next: readonly string[]): string[] {
  const old = new Set(previous);
  return next.filter((l) => !old.has(l));
}

/** The added lines that mention tech roles, in page order. */
export function techLines(added: readonly string[], matcher: TechMatcher): string[] {
  return added.filter((l) => matcher.isTechLine(l));
}

function capLine(line: string): string {
  return line.length > WATCH_ALERT_MAX_LINE_CHARS ? line.slice(0, WATCH_ALERT_MAX_LINE_CHARS - 1).trimEnd() + '…' : line;
}

/** Alert lines: newest first, deduplicated, at most 10 lines of at most 200 chars. */
export function mergeAlertLines(newer: readonly string[], older: readonly string[] = []): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...newer, ...older]) {
    const line = capLine(raw.trim());
    if (line === '' || seen.has(line)) continue;
    seen.add(line);
    out.push(line);
    if (out.length >= WATCH_ALERT_MAX_LINES) break;
  }
  return out;
}

/** Whether an open alert detected at `detectedAt` is still inside the merge window at `now`. */
export function withinMergeWindow(detectedAt: string, now: Date): boolean {
  const t = Date.parse(detectedAt);
  return Number.isFinite(t) && now.getTime() - t >= 0 && now.getTime() - t < ALERT_MERGE_WINDOW_MS;
}
