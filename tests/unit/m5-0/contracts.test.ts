/**
 * M5-0: watchlist contracts, board identity helpers, IPC channels and their NOT_IMPLEMENTED stubs.
 */
import { describe, expect, it } from 'vitest';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { registerWatchlistStubs, WATCHLIST_CHANNELS } from '../../../src/main/ipc/watchlist-stubs';
import { normalizeRawJob } from '../../../src/main/sources';
import { GREENHOUSE_API } from '../../../src/main/sources/greenhouse';
import { LEVER_API } from '../../../src/main/sources/lever';
import { ASHBY_API } from '../../../src/main/sources/ashby';
import {
  ATS_TYPES,
  BOARD_API_HOSTS,
  COMPANY_DISCOVERY_ORIGINS,
  CompanyCandidateSchema,
  CompanySchema,
  DISCOVERY_SOURCE_IDS,
  FILLABLE_ATS_TYPES,
  IMPORT_MAX_REVIEW_ROWS,
  IPC_CHANNEL_NAMES,
  ImportCommitRequestSchema,
  ImportPickResultSchema,
  ImportPreviewSchema,
  POLLED_ATS_TYPES,
  SOURCE_IDS,
  SettingsPatchSchema,
  WATCH_ALERT_MAX_LINES,
  WATCH_STATUS_REASONS,
  WatchAlertDismissSchema,
  WatchAlertSchema,
  WatchUrlSchema,
  WatchlistEntrySchema,
  WatchlistQuerySchema,
  WatchlistUpdateSchema,
  boardApiHost,
  channels,
  defaultSettings,
  isPolledAtsType,
  parseWorkdaySlug,
  smartRecruitersBoard,
  workdayBoard,
  type Company,
} from '../../../src/shared/contracts';

const company: Company = {
  id: 1,
  name: 'Acme',
  nameKey: 'acme',
  atsType: 'workday',
  boardSlug: 'acme.wd5.careers',
  boardRef: 'Careers',
  discoveredVia: 'import',
  lastPolledAt: null,
  archivedAt: null,
  careersUrl: 'https://acme.wd5.myworkdayjobs.com/en-US/Careers',
  website: 'http://acme.example.com',
  province: 'AB',
  city: 'Calgary',
  linkTypeHint: 'workday',
  watchMode: 'board',
  enabled: true,
  watchStatus: 'ok',
  watchStatusReason: null,
  importBatchId: 3,
  removedAt: null,
};

describe('company contract (M5)', () => {
  it('adds the new ATS types as prepare-only and the import origin', () => {
    for (const t of ['smartrecruiters', 'workable', 'recruitee', 'workday', 'other']) expect(ATS_TYPES).toContain(t);
    expect([...FILLABLE_ATS_TYPES]).toEqual(['greenhouse', 'lever', 'ashby']);
    expect([...POLLED_ATS_TYPES].sort()).toEqual(['ashby', 'greenhouse', 'lever', 'recruitee', 'smartrecruiters', 'workable', 'workday']);
    expect(isPolledAtsType('workday')).toBe(true);
    expect(isPolledAtsType('other')).toBe(false);
    expect(COMPANY_DISCOVERY_ORIGINS).toContain('import');
    expect(WATCH_STATUS_REASONS).toEqual(
      expect.arrayContaining(['no_link', 'not_a_careers_page', 'shared_link', 'job_aggregator', 'no_https', 'redirects_elsewhere', 'needs_javascript', 'robots_disallowed', 'http_error', 'too_large', 'not_html']),
    );
  });

  it('CompanySchema carries the watch fields', () => {
    expect(CompanySchema.parse(company)).toEqual(company);
    expect(CompanySchema.safeParse({ ...company, province: 'Alberta' }).success).toBe(false);
    expect(CompanySchema.safeParse({ ...company, watchMode: 'rss' }).success).toBe(false);
    expect(CompanySchema.safeParse({ ...company, watchStatusReason: 'other' }).success).toBe(false);
    expect(CompanySchema.safeParse({ ...company, linkTypeHint: 'x'.repeat(41) }).success).toBe(false);
    expect(CompanySchema.safeParse({ ...company, boardRef: 'a/b' }).success).toBe(false);
    expect(CompanySchema.safeParse({ ...company, enabled: 1 }).success).toBe(false);
    const { enabled: _enabled, ...missing } = company;
    expect(CompanySchema.safeParse(missing).success).toBe(false);
  });

  it.each([
    ['http://acme.example.com/careers', true],
    ['https://acme.example.com/careers?x=1#y', true],
    ['https://user:pw@acme.example.com/', false],
    ['javascript:alert(1)', false],
    ['file:///etc/passwd', false],
    ['data:text/html,hi', false],
    ['ftp://acme.example.com/', false],
    ['https://127.0.0.1/careers', false],
    ['https://localhost/careers', false],
    ['http://192.168.1.10/', false],
    [`https://acme.example.com/${'a'.repeat(2048)}`, false],
  ])('WatchUrlSchema %s -> %s', (url, ok) => {
    expect(WatchUrlSchema.safeParse(url).success).toBe(ok);
  });

  it('CompanyCandidate may carry a boardRef', () => {
    expect(CompanyCandidateSchema.parse({ name: 'Acme', atsType: 'workday', boardSlug: 'acme.wd5.careers', boardRef: 'Careers' }).boardRef).toBe('Careers');
    expect(CompanyCandidateSchema.parse({ name: 'Acme', atsType: 'greenhouse', boardSlug: 'acme' }).boardRef).toBeUndefined();
  });
});

describe('board identity helpers', () => {
  it('workdayBoard builds the lower-case slug and keeps the site case in boardRef', () => {
    expect(workdayBoard('altagas', 3, 'AltaGas')).toEqual({ boardSlug: 'altagas.wd3.altagas', boardRef: 'AltaGas' });
    expect(workdayBoard('acme-co', 999, 'External_Careers-1')).toEqual({ boardSlug: 'acme-co.wd999.external_careers-1', boardRef: 'External_Careers-1' });
  });

  it.each([
    ['Acme', 1, 'Careers'],
    ['-acme', 1, 'Careers'],
    ['ac.me', 1, 'Careers'],
    ['a'.repeat(64), 1, 'Careers'],
    ['acme', 0, 'Careers'],
    ['acme', 1000, 'Careers'],
    ['acme', 1.5, 'Careers'],
    ['acme', 1, ''],
    ['acme', 1, '_Careers'],
    ['acme', 1, 'Care.ers'],
    ['acme', 1, 'Care/ers'],
    ['acme', 1, 'Careers#'],
    ['acme', 1, 'a'.repeat(101)],
    // 63 + ".wd1." + 40 > 100 chars: the slug would not fit BoardSlugSchema.
    ['a'.repeat(63), 1, 'b'.repeat(40)],
  ])('workdayBoard(%j, %j, %j) is null', (tenant, n, site) => {
    expect(workdayBoard(tenant, n, site)).toBeNull();
  });

  it('parseWorkdaySlug round-trips workdayBoard and checks the ref', () => {
    const b = workdayBoard('altagas', 3, 'AltaGas')!;
    expect(parseWorkdaySlug(b.boardSlug, b.boardRef)).toEqual({ tenant: 'altagas', n: 3, site: 'AltaGas', host: 'altagas.wd3.myworkdayjobs.com' });
    expect(parseWorkdaySlug(b.boardSlug, 'Other')).toBeNull();
    expect(parseWorkdaySlug(b.boardSlug, null)).toBeNull();
    expect(parseWorkdaySlug('altagas.wd03.altagas', 'AltaGas')).toBeNull();
    expect(parseWorkdaySlug('altagas.altagas', 'AltaGas')).toBeNull();
    expect(parseWorkdaySlug('AltaGas.wd3.altagas', 'AltaGas')).toBeNull();
    expect(parseWorkdaySlug('a.wd1.b.evil', 'b')).toBeNull();
  });

  it('smartRecruitersBoard lower-cases the slug and keeps the identifier', () => {
    expect(smartRecruitersBoard('BantrelCo1')).toEqual({ boardSlug: 'bantrelco1', boardRef: 'BantrelCo1' });
    for (const bad of ['', 'a/b', '../x', 'a.b', 'a b', 'x'.repeat(101), '-a']) expect(smartRecruitersBoard(bad)).toBeNull();
  });

  it('boardApiHost: fixed hosts match the adapters; per-company hosts come only from valid slugs', () => {
    expect(new URL(GREENHOUSE_API).host).toBe(BOARD_API_HOSTS.greenhouse);
    expect(new URL(LEVER_API).host).toBe(BOARD_API_HOSTS.lever);
    expect(new URL(ASHBY_API).host).toBe(BOARD_API_HOSTS.ashby);
    expect(boardApiHost('greenhouse', 'acme')).toBe('boards-api.greenhouse.io');
    expect(boardApiHost('smartrecruiters', 'bantrelco1')).toBe('api.smartrecruiters.com');
    expect(boardApiHost('workable', 'cntral')).toBe('apply.workable.com');
    expect(boardApiHost('recruitee', 'acme')).toBe('acme.recruitee.com');
    expect(boardApiHost('workday', 'altagas.wd3.altagas')).toBe('altagas.wd3.myworkdayjobs.com');
    expect(boardApiHost('other', 'acme')).toBeNull();
  });

  it.each([
    ['recruitee', 'evil.com#'],
    ['recruitee', 'evil.com'],
    ['recruitee', 'a.b'],
    ['recruitee', 'Acme'],
    ['recruitee', '..'],
    ['recruitee', '%2e'],
    ['recruitee', ' acme'],
    ['recruitee', 'acme/'],
    ['recruitee', ''],
    ['workable', 'a.b'],
    ['workday', 'a.wd1.myworkdayjobs.com.evil'],
    ['workday', 'acme.wd1.Careers'],
    ['workday', 'acme.wd1.careers.evil.com'],
    ['workday', 'acme.wd0.careers'],
    ['workday', '..wd1.x'],
    ['workday', 'acme.wd1.%2e'],
    ['workday', 'acme'],
    ['greenhouse', 'evil.com#'],
    ['greenhouse', 'ACME'],
  ] as const)('boardApiHost(%s, %j) is null', (ats, slug) => {
    expect(boardApiHost(ats, slug)).toBeNull();
  });
});

describe('watchlist contracts', () => {
  it('WatchlistEntry = company watch fields + lastCheckedAt, unreadAlerts, suggestedBoard', () => {
    const entry = {
      id: 1,
      name: 'Acme',
      atsType: 'other',
      boardSlug: null,
      careersUrl: 'https://acme.example.com/careers',
      website: null,
      province: 'ON',
      city: null,
      watchMode: 'page',
      enabled: true,
      watchStatus: 'needs_review',
      watchStatusReason: 'needs_javascript',
      archivedAt: null,
      importBatchId: 1,
      lastCheckedAt: null,
      unreadAlerts: 2,
      suggestedBoard: { atsType: 'greenhouse', boardSlug: 'acme' },
    };
    expect(WatchlistEntrySchema.parse(entry)).toEqual(entry);
    expect(WatchlistEntrySchema.safeParse({ ...entry, suggestedBoard: { atsType: 'other', boardSlug: 'acme' } }).success).toBe(false);
  });

  it('WatchAlert lines are plain text, at most 10 x 200 chars', () => {
    const alert = { id: 1, companyId: 1, companyName: 'Acme', province: null, city: null, url: 'https://acme.example.com/careers', detectedAt: '2026-12-08T10:00:00.000Z', lines: ['Senior Backend Developer'], dismissedAt: null };
    expect(WatchAlertSchema.safeParse(alert).success).toBe(true);
    expect(WatchAlertSchema.safeParse({ ...alert, lines: Array(WATCH_ALERT_MAX_LINES + 1).fill('x') }).success).toBe(false);
    expect(WatchAlertSchema.safeParse({ ...alert, lines: ['x'.repeat(201)] }).success).toBe(false);
    expect(WatchAlertSchema.safeParse({ ...alert, url: 'javascript:alert(1)' }).success).toBe(false);
  });

  it('ImportPreview: base file name only, bounded review rows, opaque token', () => {
    const board = Object.fromEntries(ATS_TYPES.map((t) => [t, 0]));
    const preview = {
      token: 'tok_abcdefghijklmnop',
      fileName: 'companies.xlsx',
      sheetsRead: ['All', 'Not Verified (page unreachable)'],
      totalRows: 10,
      distinctLinks: 8,
      counts: { board: { ...board, greenhouse: 2, workday: 1 }, page: 4, needsReview: 1, off: 1, duplicates: 2, alreadyKnown: 0 },
      reviewRows: [{ rowId: 7, name: 'Azure Ltd.', province: 'BC', url: 'https://azure.microsoft.com/en-ca/resources/students/', reason: 'shared_link', plannedMode: 'page', plannedAts: 'other' }],
      offRows: 1,
      offSample: [{ rowId: 9, name: 'Gone Inc', province: null, url: null }],
    };
    expect(ImportPreviewSchema.parse(preview)).toEqual(preview);
    expect(ImportPickResultSchema.safeParse(preview).success).toBe(true);
    expect(ImportPickResultSchema.safeParse({ cancelled: true }).success).toBe(true);
    expect(ImportPickResultSchema.safeParse({ cancelled: false }).success).toBe(false);
    expect(ImportPreviewSchema.safeParse({ ...preview, fileName: '/Users/me/companies.xlsx' }).success).toBe(false);
    expect(ImportPreviewSchema.safeParse({ ...preview, fileName: 'C:\\x\\companies.xlsx' }).success).toBe(false);
    expect(ImportPreviewSchema.safeParse({ ...preview, token: 'short' }).success).toBe(false);
    const row = preview.reviewRows[0]!;
    expect(ImportPreviewSchema.safeParse({ ...preview, reviewRows: Array(IMPORT_MAX_REVIEW_ROWS + 1).fill(row) }).success).toBe(false);
    // Every ATS type is counted (types without an API stay 0).
    expect(ImportPreviewSchema.safeParse({ ...preview, counts: { ...preview.counts, board: { greenhouse: 1 } } }).success).toBe(false);
  });

  it('ImportCommitRequest carries row ids, never rows', () => {
    expect(ImportCommitRequestSchema.safeParse({ token: 'tok_abcdefghijklmnop', includeRowIds: [1, 2], includeOff: true }).success).toBe(true);
    expect(ImportCommitRequestSchema.safeParse({ token: 'tok_abcdefghijklmnop', includeRowIds: [], includeOff: false, rows: [] }).success).toBe(false);
    expect(ImportCommitRequestSchema.safeParse({ token: 'tok_abcdefghijklmnop', includeRowIds: Array(IMPORT_MAX_REVIEW_ROWS + 1).fill(1), includeOff: false }).success).toBe(false);
  });

  it('WatchlistQuery: filters optional, limit 1..200 (default 50)', () => {
    expect(WatchlistQuerySchema.parse({})).toEqual({ limit: 50 });
    expect(WatchlistQuerySchema.parse({ province: 'ON', mode: 'page', atsType: 'workday', status: 'ok', enabled: false, q: ' acme ', limit: 200, cursor: 'c1' })).toMatchObject({ q: 'acme', limit: 200 });
    expect(WatchlistQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(WatchlistQuerySchema.safeParse({ limit: 201 }).success).toBe(false);
    expect(WatchlistQuerySchema.safeParse({ province: 'XX' }).success).toBe(false);
  });

  it('WatchlistUpdate needs a field; the careers URL is validated', () => {
    expect(WatchlistUpdateSchema.safeParse({ companyId: 1 }).success).toBe(false);
    expect(WatchlistUpdateSchema.safeParse({ companyId: 1, enabled: false }).success).toBe(true);
    expect(WatchlistUpdateSchema.safeParse({ companyId: 1, careersUrl: 'https://acme.example.com/jobs' }).success).toBe(true);
    expect(WatchlistUpdateSchema.safeParse({ companyId: 1, careersUrl: 'https://10.0.0.1/jobs' }).success).toBe(false);
  });

  it('alert dismiss: ids (1..500) or all', () => {
    expect(WatchAlertDismissSchema.safeParse({ ids: [1, 2] }).success).toBe(true);
    expect(WatchAlertDismissSchema.safeParse({ all: true }).success).toBe(true);
    expect(WatchAlertDismissSchema.safeParse({ ids: [] }).success).toBe(false);
    expect(WatchAlertDismissSchema.safeParse({ ids: Array(501).fill(1) }).success).toBe(false);
    expect(WatchAlertDismissSchema.safeParse({ all: false }).success).toBe(false);
    expect(WatchAlertDismissSchema.safeParse({ ids: [1], all: true }).success).toBe(false);
  });

  it('settings: watchlist section with defaults, accepted by settings.set', () => {
    expect(defaultSettings().watchlist).toEqual({ pageChecksEnabled: true, pageCheckIntervalHours: 24, extraKeywords: [] });
    expect(SettingsPatchSchema.parse({ watchlist: { pageCheckIntervalHours: 168, extraKeywords: ['rust'] } }).watchlist).toEqual({ pageChecksEnabled: true, pageCheckIntervalHours: 168, extraKeywords: ['rust'] });
    for (const bad of [{ pageCheckIntervalHours: 11 }, { pageCheckIntervalHours: 169 }, { pageCheckIntervalHours: 24.5 }, { extraKeywords: ['x'] }, { extraKeywords: ['x'.repeat(41)] }, { extraKeywords: Array(51).fill('rust') }]) {
      expect(SettingsPatchSchema.safeParse({ watchlist: bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('job sources gain the four new boards (each a discovery source); stub normalizers return null', () => {
    for (const s of ['smartrecruiters', 'workable', 'recruitee', 'workday'] as const) {
      expect(SOURCE_IDS).toContain(s);
      expect(DISCOVERY_SOURCE_IDS).toContain(s);
      expect(defaultSettings().discovery.sources[s]).toEqual({ enabled: true });
      expect(normalizeRawJob({ source: s, externalId: '1', boardSlug: 'acme', fetchedAt: '2026-12-08T10:00:00.000Z', payload: {} })).toBeNull();
    }
  });
});

describe('watchlist IPC channels', () => {
  const trusted = {} as IpcSenderEvent;

  it('every channel name has exactly one dot (the preload maps `<namespace>.<method>`)', () => {
    for (const name of IPC_CHANNEL_NAMES) expect(name).toMatch(/^[a-z]+\.[A-Za-z]+$/);
    const methods = IPC_CHANNEL_NAMES.map((n) => n.split('.').slice(0, 2).join('.'));
    expect(new Set(methods).size).toBe(IPC_CHANNEL_NAMES.length);
  });

  it('all eleven watchlist channels exist and are stubbed', () => {
    expect([...WATCHLIST_CHANNELS].sort()).toEqual(IPC_CHANNEL_NAMES.filter((n) => n.startsWith('watchlist.')).sort());
    expect(WATCHLIST_CHANNELS).toHaveLength(11);
  });

  it('no watchlist channel accepts a file path or a URL to fetch', () => {
    expect(channels['watchlist.importPick'].input.safeParse({ path: '/etc/passwd' }).success).toBe(false);
    expect(channels['watchlist.openPage'].input.safeParse({ companyId: 1, url: 'https://evil.example' }).success).toBe(false);
    expect(channels['watchlist.checkNow'].input.safeParse({ url: 'https://evil.example' }).success).toBe(false);
    expect(channels['watchlist.checkNow'].input.safeParse(undefined).success).toBe(true);
    expect(channels['watchlist.list'].input.safeParse(undefined).success).toBe(true);
    expect(channels['watchlist.alertsList'].input.parse(undefined)).toEqual({ includeDismissed: false, limit: 50 });
  });

  it('stubs answer NOT_IMPLEMENTED for valid input and never replace a real handler', async () => {
    const real = () => ({ unreadAlerts: 1, needsReview: 0, lastRunAt: null });
    const handlers: IpcHandlers = { 'watchlist.summary': real };
    registerWatchlistStubs(handlers);
    expect(handlers['watchlist.summary']).toBe(real);
    const router = createIpcRouter({ isTrustedSender: () => true, handlers });
    const valid: Record<(typeof WATCHLIST_CHANNELS)[number], unknown> = {
      'watchlist.importPick': undefined,
      'watchlist.importCommit': { token: 'tok_abcdefghijklmnop', includeRowIds: [], includeOff: false },
      'watchlist.list': { limit: 10 },
      'watchlist.update': { companyId: 1, enabled: true },
      'watchlist.acceptSuggestion': { companyId: 1 },
      'watchlist.remove': { companyIds: [1] },
      'watchlist.alertsList': undefined,
      'watchlist.alertsDismiss': { ids: [1] },
      'watchlist.checkNow': { companyId: 1 },
      'watchlist.openPage': { companyId: 1 },
      'watchlist.summary': undefined,
    };
    for (const name of WATCHLIST_CHANNELS) {
      const result = await router.dispatch(name, trusted, valid[name]);
      if (name === 'watchlist.summary') expect(result).toEqual({ ok: true, data: { unreadAlerts: 1, needsReview: 0, lastRunAt: null } });
      else expect(result, name).toEqual({ ok: false, error: { code: 'NOT_IMPLEMENTED', message: `${name} is not implemented yet` } });
    }
  });
});
