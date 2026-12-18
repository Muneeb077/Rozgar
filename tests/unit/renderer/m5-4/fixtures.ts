/** M5-4 renderer fixtures: watchlist entries, alerts and import previews (synthetic). */
import type { ImportPreview, ImportReviewRow, WatchAlert, WatchlistEntry, WatchlistListResult } from '../../../../src/shared/contracts';

let seq = 0;

export function entry(over: Partial<WatchlistEntry> = {}): WatchlistEntry {
  const id = over.id ?? ++seq + 500;
  return {
    id,
    name: `Company ${id}`,
    atsType: 'other',
    boardSlug: null,
    careersUrl: `https://careers-${id}.example.com/jobs`,
    website: null,
    province: 'ON',
    city: 'Toronto',
    watchMode: 'page',
    enabled: true,
    watchStatus: 'ok',
    watchStatusReason: null,
    archivedAt: null,
    importBatchId: 1,
    lastCheckedAt: null,
    unreadAlerts: 0,
    suggestedBoard: null,
    ...over,
  };
}

export function listResult(entries: WatchlistEntry[], over: Partial<WatchlistListResult> = {}): WatchlistListResult {
  return {
    entries,
    nextCursor: null,
    totals: {
      matching: entries.length,
      all: entries.length,
      board: entries.filter((e) => e.watchMode === 'board').length,
      page: entries.filter((e) => e.watchMode === 'page').length,
      needsReview: entries.filter((e) => e.watchStatus === 'needs_review').length,
      unreachable: entries.filter((e) => e.watchStatus === 'unreachable').length,
      off: entries.filter((e) => !e.enabled).length,
    },
    ...over,
  };
}

export function alert(over: Partial<WatchAlert> = {}): WatchAlert {
  const id = over.id ?? ++seq + 900;
  return {
    id,
    companyId: 7,
    companyName: 'Acme Robotics',
    province: 'BC',
    city: 'Vancouver',
    url: 'https://acme.example.com/careers',
    detectedAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
    lines: ['Senior Backend Developer', 'Data Engineer (Remote)'],
    dismissedAt: null,
    ...over,
  };
}

export function reviewRow(rowId: number, over: Partial<ImportReviewRow> = {}): ImportReviewRow {
  return {
    rowId,
    name: `Review Co ${rowId}`,
    province: 'AB',
    url: `https://junk-${rowId}.example.com/blog/post`,
    reason: 'not_a_careers_page',
    plannedMode: 'page',
    plannedAts: 'other',
    ...over,
  };
}

export function preview(over: Partial<ImportPreview> = {}): ImportPreview {
  return {
    token: 'tok_0123456789abcdef',
    fileName: 'companies.xlsx',
    sheetsRead: ['All', 'Not Verified (page unreachable)'],
    totalRows: 120,
    distinctLinks: 96,
    counts: {
      board: { greenhouse: 12, lever: 0, ashby: 3, workday: 7, other: 0, smartrecruiters: 0, workable: 1, recruitee: 0 },
      page: 61,
      needsReview: 3,
      off: 2,
      duplicates: 9,
      alreadyKnown: 4,
    },
    reviewRows: [reviewRow(10), reviewRow(11, { reason: 'shared_link', name: 'Azure Ltd.' }), reviewRow(12)],
    offRows: 2,
    offSample: [
      { rowId: 40, name: 'Unverified One', province: 'ON', url: 'https://u1.example.com/careers' },
      { rowId: 41, name: 'Unverified Two', province: null, url: null },
    ],
    ...over,
  };
}
