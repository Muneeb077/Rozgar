/**
 * M5-1 end to end on a real encrypted DB and the real ExcelJS worker process (child_process fork of the
 * tracker worker): pick (stubbed dialog) -> preview counts -> commit -> registry rows -> a second
 * import is all `alreadyKnown` -> discovery's board query returns the new enabled boards of all seven
 * types and no page rows. Then the watchlist list / update / acceptSuggestion / summary channels.
 * Every company and URL is synthetic.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { initCore, type Core } from '../../../src/main/db/bootstrap';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { createDiscoveryRepos, createWatchlistRepos, type DiscoveryRepos, type WatchlistRepos } from '../../../src/main/repos';
import { growFromJobs } from '../../../src/main/discovery/registry';
import { createExcelHost, type ExcelHost } from '../../../src/main/tracker/excel-host';
import { registerWatchlistHandlers } from '../../../src/main/watchlist/handlers';
import { createWatchlistImporter, type WatchlistImporter } from '../../../src/main/watchlist/import';
import { createWatchlistService } from '../../../src/main/watchlist/service';
import {
  ImportPickResultSchema,
  POLLED_ATS_TYPES,
  WatchlistImportResultSchema,
  WatchlistListResultSchema,
  type ImportPreview,
} from '../../../src/shared/contracts';
import { makeJob } from '../../helpers/discovery-db';
import { fakeKeyWrapper, MIGRATIONS_FOLDER, tempDir } from '../../helpers/security-core';
import { HEADER, row, workbook } from '../../unit/m5-1/helpers';

let tmp: { dir: string; cleanup(): void };
let core: Core;
let repos: DiscoveryRepos;
let watch: WatchlistRepos;
let importer: WatchlistImporter;
let host: ExcelHost;
let handlers: IpcHandlers;
let picked: string | null;
const event = { sender: null } as unknown as IpcSenderEvent;

beforeAll(() => {
  host = createExcelHost({ timeoutMs: 60_000 });
});
afterAll(async () => {
  await host.close();
});

beforeEach(async () => {
  tmp = tempDir('rozgar-m5-1-');
  core = await initCore({ userData: join(tmp.dir, 'userData'), keyWrapper: fakeKeyWrapper(), migrationsFolder: MIGRATIONS_FOLDER, version: '0.0.0-test' });
  repos = createDiscoveryRepos(core.db.orm);
  watch = createWatchlistRepos(core.db.orm);
  importer = createWatchlistImporter({ orm: core.db.orm, companies: repos.companies, imports: watch.imports, excelHost: host });
  handlers = {};
  registerWatchlistHandlers(handlers, {
    importer,
    service: createWatchlistService({ orm: core.db.orm, companies: repos.companies, repos: watch, lastWatcherRunAt: () => '2026-12-08T09:00:00.000Z' }),
    pickFile: () => Promise.resolve(picked),
  });
});
afterEach(() => {
  core.close();
  tmp.cleanup();
});

const router = () => createIpcRouter({ handlers, isTrustedSender: () => true });
async function call<T = unknown>(channel: string, input?: unknown): Promise<T> {
  const r = await router().dispatch(channel, event, input);
  if (!r.ok) throw new Error(`${channel}: ${r.error.code} ${r.error.message}`);
  return r.data as T;
}

/** A synthetic workbook in the user's layout: All + per-province copies, Not Verified, Summary. */
async function sampleFile(): Promise<string> {
  const rows = [
    row('Contoso Inc.', 'Ontario', 'https://boards.greenhouse.io/contoso', { linkType: 'greenhouse' }),
    row('Contoso Holdings', 'Ontario', 'https://job-boards.greenhouse.io/contoso/jobs/1'),
    row('Fabrikam Ltd.', 'British Columbia', 'https://jobs.lever.co/fabrikam'),
    row('Tailspin Toys', 'BC', 'https://jobs.ashbyhq.com/tailspin'),
    row('Bantam Co', 'ON', 'https://jobs.smartrecruiters.com/oneclick-ui/company/BantamCo1/job/123', { linkType: 'smartrecruiters' }),
    row('Central Co', 'ON', 'https://centralco.workable.com/j/ABC123'),
    row('Example Firm', 'BC', 'https://examplefirm.recruitee.com/'),
    row('Example Gas Ltd.', 'BC', 'http://examplegas.wd3.myworkdayjobs.com/en-US/ExampleGas', { linkType: 'workday' }),
    row('Page Co', 'ON', 'http://www.page-co.example/careers'),
    row('Icims Co', 'ON', 'https://careers-icimsco.icims.com/jobs', { linkType: 'icims' }),
    row('Doc Co', 'BC', 'https://doc.workday.com/workday-education/en-us/course-manuals/x.html', { linkType: 'workday' }),
    row('Azure One Ltd.', 'BC', 'https://azure.microsoft.com/en-ca/resources/students/'),
    row('Aggregator Co', 'ON', 'https://ca.indeed.com/cmp/aggregator-co'),
    row('Website Only Co', 'ON', null, { website: 'https://website-only.example' }),
  ];
  const nv = [row('Unverified Co', 'ON', 'https://unverified.example/careers'), row('Unverified Board', 'BC', 'https://jobs.lever.co/unverifiedboard')];
  const data = await workbook({
    'British Columbia': [HEADER, ...rows.filter((r) => r[1] === 'British Columbia' || r[1] === 'BC')],
    Ontario: [HEADER, ...rows.filter((r) => r[1] === 'Ontario' || r[1] === 'ON')],
    'Not Verified (page unreachable)': [HEADER, ...nv],
    All: [HEADER, ...rows],
    Summary: [['Province', 'Code', 'Companies'], ['British Columbia', 'BC', 7]],
  });
  const path = join(tmp.dir, 'companies.xlsx');
  writeFileSync(path, data);
  return path;
}

describe('import: pick -> preview -> commit', () => {
  it('previews, commits, and a second import adds nothing', async () => {
    picked = await sampleFile();
    const preview = ImportPickResultSchema.parse(await call('watchlist.importPick')) as ImportPreview;
    expect(preview.fileName).toBe('companies.xlsx');
    expect(JSON.stringify(preview)).not.toContain(tmp.dir);
    expect(preview.sheetsRead).toEqual(['Not Verified (page unreachable)', 'All']);
    expect(preview.totalRows).toBe(16);
    expect(preview.counts).toEqual({
      board: { greenhouse: 1, lever: 2, ashby: 1, workday: 1, other: 0, smartrecruiters: 1, workable: 1, recruitee: 1 },
      page: 3,
      needsReview: 4,
      off: 2,
      duplicates: 1,
      alreadyKnown: 0,
    });
    expect(preview.reviewRows.map((r) => [r.name, r.reason])).toEqual([
      ['Doc Co', 'not_a_careers_page'],
      ['Azure One Ltd.', 'not_a_careers_page'],
      ['Aggregator Co', 'job_aggregator'],
      ['Website Only Co', 'no_link'],
    ]);
    expect(preview.offRows).toBe(2);
    expect(preview.offSample.map((r) => r.name).sort()).toEqual(['Unverified Board', 'Unverified Co']);

    const websiteOnly = preview.reviewRows.find((r) => r.name === 'Website Only Co')!;
    const result = WatchlistImportResultSchema.parse(await call('watchlist.importCommit', { token: preview.token, includeRowIds: [websiteOnly.rowId], includeOff: false }));
    expect(result).toMatchObject({ added: 12, merged: 0, off: 2 });
    // Unticked review rows (3) + the folded duplicate (1).
    expect(result.skipped).toBe(4);

    // Registry rows.
    const sr = repos.companies.findBoard('smartrecruiters', 'bantamco1')!;
    expect(sr).toMatchObject({ boardRef: 'BantamCo1', watchMode: 'board', discoveredVia: 'import', importBatchId: result.batchId, province: 'ON', enabled: true });
    const wd = repos.companies.findBoard('workday', 'examplegas.wd3.examplegas')!;
    expect(wd).toMatchObject({ boardRef: 'ExampleGas', careersUrl: 'http://examplegas.wd3.myworkdayjobs.com/en-US/ExampleGas', linkTypeHint: 'workday' });
    expect(repos.companies.findBoard('greenhouse', 'contoso')!.name).toBe('Contoso Inc.');
    const page = repos.companies.findEmployer('page co')!;
    expect(page).toMatchObject({ watchMode: 'page', atsType: 'other', careersUrl: 'https://www.page-co.example/careers', enabled: true, watchStatus: 'ok' });
    expect(repos.companies.findEmployer('unverified co')).toMatchObject({ enabled: false, watchMode: 'page' });
    expect(repos.companies.findBoard('lever', 'unverifiedboard')).toMatchObject({ enabled: false });
    expect(repos.companies.findEmployer('website only co')).toMatchObject({ watchMode: 'page', watchStatus: 'needs_review', watchStatusReason: 'no_link', careersUrl: 'https://website-only.example/' });
    expect(repos.companies.findEmployer('doc co')).toBeNull();
    expect(watch.imports.get(result.batchId)).toMatchObject({ fileName: 'companies.xlsx', counts: { added: 12, merged: 0, skipped: 4, off: 2 } });

    // Discovery polls the new enabled boards of all seven types, never pages or off rows.
    const polled = POLLED_ATS_TYPES.flatMap((a) => repos.companies.listActiveBoards(a).map((b) => `${a}:${b.slug}:${b.ref ?? ''}`));
    expect(polled.sort()).toEqual(
      [
        'ashby:tailspin:',
        'greenhouse:contoso:',
        'lever:fabrikam:',
        'recruitee:examplefirm:',
        'smartrecruiters:bantamco1:BantamCo1',
        'workable:centralco:',
        'workday:examplegas.wd3.examplegas:ExampleGas',
      ].sort(),
    );

    // The token is single-use.
    await expect(call('watchlist.importCommit', { token: preview.token, includeRowIds: [], includeOff: false })).rejects.toThrow(/expired/);

    // Same file again: everything already known, nothing added.
    const again = ImportPickResultSchema.parse(await call('watchlist.importPick')) as ImportPreview;
    expect(again.counts.alreadyKnown).toBe(12 + 0);
    const second = await call<{ added: number; merged: number }>('watchlist.importCommit', { token: again.token, includeRowIds: again.reviewRows.map((r) => r.rowId), includeOff: true });
    expect(second.added).toBe(3); // the review rows nobody ticked the first time
    const third = ImportPickResultSchema.parse(await call('watchlist.importPick')) as ImportPreview;
    const thirdResult = await call<{ added: number; merged: number }>('watchlist.importCommit', { token: third.token, includeRowIds: third.reviewRows.map((r) => r.rowId), includeOff: true });
    expect(thirdResult.added).toBe(0);
    expect(third.counts.alreadyKnown).toBe(third.counts.page + 8 + third.counts.needsReview);
    // A merge never switches an off company on, even with includeOff.
    expect(repos.companies.findEmployer('unverified co')).toMatchObject({ enabled: false });
  }, 60_000);

  it('merges into existing registry companies without changing origin, switch or archive state', async () => {
    repos.companies.upsertBoard({ name: 'Contoso (seed)', atsType: 'greenhouse', boardSlug: 'contoso', discoveredVia: 'seed' });
    const archived = repos.companies.upsertBoard({ name: 'Fabrikam', atsType: 'lever', boardSlug: 'fabrikam', discoveredVia: 'adzuna' });
    repos.companies.archive([archived.id], '2026-11-01T00:00:00.000Z');
    repos.companies.upsertEmployer({ name: 'Page Co', discoveredVia: 'jobbank' });
    picked = await sampleFile();
    const preview = ImportPickResultSchema.parse(await call('watchlist.importPick')) as ImportPreview;
    expect(preview.counts.alreadyKnown).toBe(3);
    const result = await call<{ added: number; merged: number }>('watchlist.importCommit', { token: preview.token, includeRowIds: [], includeOff: false });
    expect(result.merged).toBe(3);
    expect(result.added).toBe(8);
    expect(repos.companies.findBoard('greenhouse', 'contoso')).toMatchObject({ name: 'Contoso (seed)', discoveredVia: 'seed', province: 'ON', careersUrl: 'https://boards.greenhouse.io/contoso', importBatchId: null });
    expect(repos.companies.findBoard('lever', 'fabrikam')).toMatchObject({ discoveredVia: 'adzuna', archivedAt: '2026-11-01T00:00:00.000Z', province: 'BC' });
    // The slug-less Job Bank employer now has a careers page to watch.
    expect(repos.companies.findEmployer('page co')).toMatchObject({ discoveredVia: 'jobbank', watchMode: 'page', careersUrl: 'https://www.page-co.example/careers' });
  }, 60_000);

  it('cancel, wrong type, and an expired preview', async () => {
    picked = null;
    expect(await call('watchlist.importPick')).toEqual({ cancelled: true });
    const bad = join(tmp.dir, 'fake.xlsx');
    writeFileSync(bad, 'Company,Careers\nA,https://a.example\n');
    picked = bad;
    const r = await router().dispatch('watchlist.importPick', event, undefined);
    expect(r).toMatchObject({ ok: false, error: { code: 'FAILED', message: expect.stringMatching(/xlsx/) as unknown } });
    expect(JSON.stringify(r)).not.toContain(tmp.dir);

    let t = 0;
    const clocked = createWatchlistImporter({ orm: core.db.orm, companies: repos.companies, imports: watch.imports, excelHost: host, now: () => t });
    picked = await sampleFile();
    const p = await clocked.preview(picked);
    t = 31 * 60 * 1000;
    expect(() => clocked.commit({ token: p.token, includeRowIds: [], includeOff: false })).toThrow(/expired/);
  }, 60_000);

  it('aggregator apply URLs grow the registry for the new board types too (with their refs)', () => {
    const jobs = [
      makeJob({ source: 'adzuna', externalId: 'a1', atsType: 'workday', boardSlug: 'acme.wd5.careers', applyUrl: 'https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/1', companyName: 'Acme' }),
      makeJob({ source: 'adzuna', externalId: 'a2', atsType: 'smartrecruiters', boardSlug: 'bantamco1', applyUrl: 'https://jobs.smartrecruiters.com/BantamCo1/1', companyName: 'Bantam' }),
      makeJob({ source: 'adzuna', externalId: 'a3', atsType: 'recruitee', boardSlug: 'examplefirm', applyUrl: 'https://examplefirm.recruitee.com/o/dev', companyName: 'Example Firm' }),
      // No ref recoverable from the URL: skipped rather than stored without its API identifier.
      makeJob({ source: 'adzuna', externalId: 'a4', atsType: 'workday', boardSlug: 'other.wd1.site', applyUrl: 'https://example.com/apply', url: 'https://example.com/apply', companyName: 'Other' }),
    ];
    const grown = growFromJobs(repos.companies, jobs, 'adzuna');
    expect(grown.created).toBe(3);
    expect(repos.companies.findBoard('workday', 'acme.wd5.careers')).toMatchObject({ boardRef: 'Careers', discoveredVia: 'adzuna' });
    expect(repos.companies.findBoard('smartrecruiters', 'bantamco1')).toMatchObject({ boardRef: 'BantamCo1' });
  });
});

describe('watchlist channels', () => {
  async function imported(): Promise<void> {
    picked = await sampleFile();
    const p = ImportPickResultSchema.parse(await call('watchlist.importPick')) as ImportPreview;
    await call('watchlist.importCommit', { token: p.token, includeRowIds: p.reviewRows.map((r) => r.rowId), includeOff: false });
  }

  it('lists with filters, totals and paging', async () => {
    await imported();
    const all = WatchlistListResultSchema.parse(await call('watchlist.list', {}));
    expect(all.totals).toMatchObject({ all: 15, board: 8, page: 7, needsReview: 4, off: 2 });
    expect(all.entries.map((e) => e.name)[0]).toBe('Aggregator Co');
    const pages: string[] = [];
    let cursor: string | null | undefined;
    do {
      const r = WatchlistListResultSchema.parse(await call('watchlist.list', { limit: 5, ...(cursor ? { cursor } : {}) }));
      pages.push(...r.entries.map((e) => e.name));
      cursor = r.nextCursor;
    } while (cursor);
    expect(pages).toEqual(all.entries.map((e) => e.name));
    const bc = WatchlistListResultSchema.parse(await call('watchlist.list', { province: 'BC', mode: 'board' }));
    expect(bc.entries.map((e) => e.name).sort()).toEqual(['Example Firm', 'Example Gas Ltd.', 'Fabrikam Ltd.', 'Tailspin Toys', 'Unverified Board'].sort());
    expect(bc.totals.matching).toBe(5);
    const q = WatchlistListResultSchema.parse(await call('watchlist.list', { q: 'ICIMS' }));
    expect(q.entries.map((e) => e.name)).toEqual(['Icims Co']);
    const off = WatchlistListResultSchema.parse(await call('watchlist.list', { enabled: false }));
    expect(off.entries).toHaveLength(2);
    const review = WatchlistListResultSchema.parse(await call('watchlist.list', { status: 'needs_review' }));
    expect(review.entries.every((e) => e.watchStatusReason !== null)).toBe(true);
    await expect(call('watchlist.list', { cursor: 'nonsense' })).rejects.toThrow(/no longer valid/);
  }, 60_000);

  it('update: on/off, and a new careers link is re-classified (a page becomes a board)', async () => {
    await imported();
    const page = repos.companies.findEmployer('page co')!;
    watch.pages.save(page.id, { url: page.careersUrl!, lines: ['old line'] });
    const off = await call<{ enabled: boolean }>('watchlist.update', { companyId: page.id, enabled: false });
    expect(off.enabled).toBe(false);
    const board = await call<{ watchMode: string; atsType: string; boardSlug: string; enabled: boolean }>('watchlist.update', { companyId: page.id, careersUrl: 'https://pageco.wd1.myworkdayjobs.com/en-US/PageCo' });
    expect(board).toMatchObject({ watchMode: 'board', atsType: 'workday', boardSlug: 'pageco.wd1.pageco', enabled: false });
    expect(repos.companies.get(page.id)!.boardRef).toBe('PageCo');
    expect(watch.pages.get(page.id)).toBeNull();
    const junk = await call<{ watchMode: string; watchStatus: string; watchStatusReason: string }>('watchlist.update', { companyId: page.id, careersUrl: 'https://www.page-co.example/contact' });
    expect(junk).toMatchObject({ watchMode: 'page', watchStatus: 'needs_review', watchStatusReason: 'not_a_careers_page' });
    // A board another company already uses is refused with a message.
    const r = await router().dispatch('watchlist.update', event, { companyId: page.id, careersUrl: 'https://boards.greenhouse.io/contoso' });
    expect(r).toMatchObject({ ok: false, error: { code: 'FAILED' } });
  }, 60_000);

  it('acceptSuggestion switches a page company to its suggested board; summary counts', async () => {
    await imported();
    const page = repos.companies.findEmployer('icims co')!;
    await expect(call('watchlist.acceptSuggestion', { companyId: page.id })).rejects.toThrow(/no job board suggestion/);
    watch.pages.save(page.id, { url: page.careersUrl!, suggestedAts: 'smartrecruiters', suggestedSlug: 'icimsco', suggestedRef: 'IcimsCo' });
    const listed = WatchlistListResultSchema.parse(await call('watchlist.list', { q: 'icims co' }));
    expect(listed.entries[0]!.suggestedBoard).toEqual({ atsType: 'smartrecruiters', boardSlug: 'icimsco' });
    const e = await call<{ watchMode: string; atsType: string; boardSlug: string; suggestedBoard: unknown }>('watchlist.acceptSuggestion', { companyId: page.id });
    expect(e).toMatchObject({ watchMode: 'board', atsType: 'smartrecruiters', boardSlug: 'icimsco', suggestedBoard: null });
    expect(repos.companies.listActiveBoards('smartrecruiters').map((b) => b.ref)).toContain('IcimsCo');

    const alertId = watch.alerts.insert({ companyId: page.id, url: page.careersUrl!, detectedAt: '2026-12-08T10:00:00.000Z', lines: ['Senior Developer'] });
    expect(alertId).toBeGreaterThan(0);
    expect(await call('watchlist.summary')).toEqual({ unreadAlerts: 1, needsReview: 4, lastRunAt: '2026-12-08T09:00:00.000Z' });
  }, 60_000);
});
