/**
 * M5-4 pure helpers: a plain-language text for every watch status reason, the mirrored contract
 * bounds, the filter → `watchlist.list` query mapping, review-row grouping and the link check.
 */
import { describe, expect, it } from 'vitest';
import { ATS_TYPES, POLLED_ATS_TYPES, WATCH_STATUS_REASONS } from '../../../../src/shared/contracts/company';
import * as settingsContract from '../../../../src/shared/contracts/settings';
import { WATCH_ALERT_MAX_LINES, WATCHLIST_DEFAULT_PAGE } from '../../../../src/shared/contracts/watchlist';
import * as settingsMirror from '../../../../src/renderer/src/screens/settings/model';
import { INTERVAL_CHOICES, keywordError } from '../../../../src/renderer/src/screens/settings/WatchlistPanel';
import {
  ATS_LABELS,
  careersUrlError,
  DEFAULT_FILTERS,
  entryStatus,
  groupReviewRows,
  POLLED_ATS_LIST,
  REASON_SHORT,
  REASON_TEXT,
  toQuery,
  WATCH_ALERT_MAX_LINES as MIRROR_MAX_LINES,
  watchingLabel,
  WATCHLIST_PAGE,
} from '../../../../src/renderer/src/screens/watchlist/model';
import { reviewRow } from './fixtures';

describe('reason texts', () => {
  it.each(WATCH_STATUS_REASONS.map((r) => [r]))('%s has a short label and a plain-language sentence', (reason) => {
    expect(REASON_SHORT[reason]?.length).toBeGreaterThan(3);
    expect(REASON_TEXT[reason]?.length).toBeGreaterThan(40);
    expect(REASON_TEXT[reason]).toMatch(/\.$/);
    // Plain words: no machine names.
    expect(REASON_TEXT[reason]).not.toMatch(/_/);
  });

  it('has no text for a reason the contract does not know', () => {
    expect(Object.keys(REASON_TEXT).sort()).toEqual([...WATCH_STATUS_REASONS].sort());
    expect(Object.keys(REASON_SHORT).sort()).toEqual([...WATCH_STATUS_REASONS].sort());
  });

  it('needs_javascript (reworded for B5-A07: the page can still raise alerts)', () => {
    expect(REASON_TEXT.needs_javascript).toBe(
      'This page loads much of its content with JavaScript, so Rozgar may miss new jobs here. Open it now and then, or paste a direct job-board link.',
    );
  });
});

describe('mirrored contract values', () => {
  it('equal the contract', () => {
    expect(MIRROR_MAX_LINES).toBe(WATCH_ALERT_MAX_LINES);
    expect(WATCHLIST_PAGE).toBe(WATCHLIST_DEFAULT_PAGE);
    expect(Object.keys(ATS_LABELS).sort()).toEqual([...ATS_TYPES].sort());
    expect([...POLLED_ATS_LIST].sort()).toEqual([...POLLED_ATS_TYPES].sort());
    expect([
      settingsMirror.MIN_PAGE_CHECK_INTERVAL_HOURS,
      settingsMirror.MAX_PAGE_CHECK_INTERVAL_HOURS,
      settingsMirror.DEFAULT_PAGE_CHECK_INTERVAL_HOURS,
      settingsMirror.MAX_WATCH_EXTRA_KEYWORDS,
    ]).toEqual([
      settingsContract.MIN_PAGE_CHECK_INTERVAL_HOURS,
      settingsContract.MAX_PAGE_CHECK_INTERVAL_HOURS,
      settingsContract.DEFAULT_PAGE_CHECK_INTERVAL_HOURS,
      settingsContract.MAX_WATCH_EXTRA_KEYWORDS,
    ]);
  });

  it('every interval choice is a valid setting', () => {
    for (const c of INTERVAL_CHOICES) {
      expect(settingsContract.WatchlistSettingsSchema.safeParse({ pageCheckIntervalHours: c.hours }).success).toBe(true);
    }
    expect(INTERVAL_CHOICES.map((c) => c.label)).toEqual(['Every 12 hours', 'Daily', 'Every 2 days', 'Weekly']);
  });
});

describe('filters → watchlist.list query', () => {
  it('defaults: one page of 50, no filters', () => {
    expect(toQuery(DEFAULT_FILTERS)).toEqual({ limit: 50 });
  });

  it('maps search, province, watching and status', () => {
    expect(toQuery({ q: '  acme ', province: 'BC', watching: 'page', status: 'needs_review' }, 'o:50')).toEqual({
      limit: 50,
      q: 'acme',
      province: 'BC',
      mode: 'page',
      status: 'needs_review',
      cursor: 'o:50',
    });
    expect(toQuery({ ...DEFAULT_FILTERS, watching: 'workday' })).toEqual({ limit: 50, mode: 'board', atsType: 'workday' });
    expect(toQuery({ ...DEFAULT_FILTERS, watching: 'board' })).toEqual({ limit: 50, mode: 'board' });
    expect(toQuery({ ...DEFAULT_FILTERS, status: 'off' })).toEqual({ limit: 50, enabled: false });
    expect(toQuery({ ...DEFAULT_FILTERS, status: 'ok' })).toEqual({ limit: 50, status: 'ok', enabled: true });
    expect(toQuery({ ...DEFAULT_FILTERS, status: 'unreachable' })).toEqual({ limit: 50, status: 'unreachable' });
  });

  it('every query it builds is valid for the contract', async () => {
    const { WatchlistQuerySchema } = await import('../../../../src/shared/contracts/watchlist');
    for (const watching of ['any', 'board', 'page', ...POLLED_ATS_TYPES] as const) {
      for (const status of ['any', 'ok', 'needs_review', 'unreachable', 'off'] as const) {
        expect(WatchlistQuerySchema.safeParse(toQuery({ q: 'x'.repeat(250), province: 'ON', watching, status }, 'o:1')).success).toBe(true);
      }
    }
  });
});

describe('entries', () => {
  it('status: the off switch wins', () => {
    expect(entryStatus({ enabled: false, watchStatus: 'needs_review' })).toBe('off');
    expect(entryStatus({ enabled: true, watchStatus: 'unreachable' })).toBe('unreachable');
  });

  it('watching label', () => {
    expect(watchingLabel({ watchMode: 'board', atsType: 'greenhouse' })).toBe('Greenhouse board');
    expect(watchingLabel({ watchMode: 'board', atsType: 'workday' })).toBe('Workday board');
    expect(watchingLabel({ watchMode: 'page', atsType: 'other' })).toBe('Careers page');
  });
});

describe('import review rows', () => {
  it('groups by reason in a fixed order, keeping file order', () => {
    const rows = [reviewRow(1, { reason: 'shared_link' }), reviewRow(2), reviewRow(3, { reason: 'shared_link' }), reviewRow(4, { reason: 'no_link' })];
    expect(groupReviewRows(rows).map((g) => [g.reason, g.rows.map((r) => r.rowId)])).toEqual([
      ['no_link', [4]],
      ['not_a_careers_page', [2]],
      ['shared_link', [1, 3]],
    ]);
  });
});

describe('links and keywords', () => {
  it('careers link check', () => {
    expect(careersUrlError('')).toMatch(/Paste/);
    expect(careersUrlError('acme.com/careers')).toMatch(/full link/);
    expect(careersUrlError('ftp://acme.com/x')).toMatch(/https/);
    expect(careersUrlError('https://me:pw@acme.com/')).toMatch(/password/);
    expect(careersUrlError('http://acme.com/careers')).toBeNull();
    expect(careersUrlError(' https://boards.greenhouse.io/acme ')).toBeNull();
  });

  it('keyword check mirrors the contract', () => {
    expect(keywordError('a', [])).toMatch(/at least 2/);
    expect(keywordError('x'.repeat(41), [])).toMatch(/at most 40/);
    expect(keywordError('kotlin', ['Kotlin'])).toMatch(/already/);
    expect(keywordError('rust', Array.from({ length: 50 }, (_, i) => `kw${i}`))).toMatch(/at most 50/);
    expect(keywordError(' Kotlin ', [])).toBeNull();
  });
});
