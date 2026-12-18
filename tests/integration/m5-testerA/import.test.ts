/**
 * Tester A (M5, round 1): the watchlist import end to end on synthetic workbooks in the user's real
 * layout (README "Facts"): an `All` sheet plus per-province copies, a "Not Verified" sheet, `Summary`,
 * shared links, junk links, `http:` links, single-job SmartRecruiters / Workable links and Workday
 * locale paths. Real encrypted DB, the IPC router, the ExcelJS ops in process. Every value is invented.
 *
 * Known bugs are `it.fails` with their ledger id (docs/loop/M5/bugs-testerA.md).
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { initCore, type Core } from '../../../src/main/db/bootstrap';
import { company } from '../../../src/main/db/schema';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { createDiscoveryRepos, createWatchlistRepos, type DiscoveryRepos, type WatchlistRepos } from '../../../src/main/repos';
import { registerWatchlistHandlers } from '../../../src/main/watchlist/handlers';
import { registerWatchlistAlertHandlers } from '../../../src/main/watchlist/alerts-handlers';
import { createWatchlistImporter, type WatchlistImporter } from '../../../src/main/watchlist/import';
import { createWatchlistService } from '../../../src/main/watchlist/service';
import { createWatcherStore } from '../../../src/main/watcher/store';
import { POLLED_ATS_TYPES, type ImportPreview, type WatchlistImportResult } from '../../../src/shared/contracts';
import { fakeKeyWrapper, MIGRATIONS_FOLDER, tempDir } from '../../helpers/security-core';
import { HEADER, inProcessHost, row, workbook, type CellInput } from '../../unit/m5-1/helpers';

let tmp: { dir: string; cleanup(): void };
let core: Core;
let repos: DiscoveryRepos;
let watch: WatchlistRepos;
let importer: WatchlistImporter;
let handlers: IpcHandlers;
let picked: string | null;
let clock = 0;
const event = { sender: null } as unknown as IpcSenderEvent;

beforeEach(async () => {
  tmp = tempDir('rozgar-m5-tA-');
  core = await initCore({ userData: join(tmp.dir, 'userData'), keyWrapper: fakeKeyWrapper(), migrationsFolder: MIGRATIONS_FOLDER, version: '0.0.0-test' });
  repos = createDiscoveryRepos(core.db.orm);
  watch = createWatchlistRepos(core.db.orm);
  clock = 1_000_000;
  importer = createWatchlistImporter({ orm: core.db.orm, companies: repos.companies, imports: watch.imports, excelHost: inProcessHost(), now: () => clock });
  handlers = {};
  registerWatchlistHandlers(handlers, {
    importer,
    service: createWatchlistService({ orm: core.db.orm, companies: repos.companies, repos: watch, lastWatcherRunAt: () => null }),
    pickFile: () => Promise.resolve(picked),
  });
});
afterEach(() => {
  core.close();
  tmp.cleanup();
});

async function call<T = unknown>(channel: string, input?: unknown, h: IpcHandlers = handlers): Promise<T> {
  const r = await createIpcRouter({ handlers: h, isTrustedSender: () => true }).dispatch(channel, event, input);
  if (!r.ok) throw new Error(`${channel}: ${r.error.code} ${r.error.message}`);
  return r.data as T;
}

let fileNo = 0;
async function file(sheets: Record<string, CellInput[][]>): Promise<string> {
  const path = join(tmp.dir, `companies-${++fileNo}.xlsx`);
  writeFileSync(path, await workbook(sheets));
  return path;
}

async function pick(path: string): Promise<ImportPreview> {
  picked = path;
  return call<ImportPreview>('watchlist.importPick');
}

const commit = (token: string, includeRowIds: number[] = [], includeOff = false) => call<WatchlistImportResult>('watchlist.importCommit', { token, includeRowIds, includeOff });

/** All company rows, without the timestamps an import may touch. */
function snapshot(): unknown[] {
  return core.db.orm
    .select()
    .from(company)
    .orderBy(company.id)
    .all()
    .map((r) => {
      const { updatedAt, createdAt, ...rest } = r as Record<string, unknown>;
      void updatedAt;
      void createdAt;
      return rest;
    });
}

// ---------------------------------------------------------------------------------------------
// The AB layout: All + one sheet per province (copies) + Summary
// ---------------------------------------------------------------------------------------------

const AB_ROWS = [
  row('Northwind Energy Ltd.', 'Alberta', 'https://northwind.wd5.myworkdayjobs.com/en-US/NorthwindCareers', { linkType: 'workday' }),
  row('Northwind Energy Services', 'Alberta', 'https://northwind.wd5.myworkdayjobs.com/fr-CA/NorthwindCareers/job/Calgary/Analyst_R1', { linkType: 'workday' }),
  row('Northwind Docs', 'Alberta', 'https://doc.workday.com/workday-education/en-us/course-manuals/talent.html', { linkType: 'workday' }),
  row('Prairie Robotics', 'Manitoba', 'https://jobs.smartrecruiters.com/oneclick-ui/company/PrairieRobotics1/job/7431/publication/abc', { linkType: 'smartrecruiters' }),
  row('Prairie Robotics Inc.', 'MB', 'https://careers.smartrecruiters.com/PrairieRobotics1', { linkType: 'smartrecruiters' }),
  row('Harbour Labs', 'Nova Scotia', 'https://harbourlabs.workable.com/j/AB12CD34', { linkType: 'workable' }),
  row('Harbour Labs Ltd.', 'NS', 'https://apply.workable.com/harbourlabs/j/EF56GH78/', { linkType: 'workable' }),
  row('Iceberg Data', 'Newfoundland and Labrador', 'https://icebergdata.recruitee.com/o/backend-developer', { linkType: 'recruitee' }),
  row('Plain Http Co', 'Alberta', 'http://www.plainhttp.example/careers/', { linkType: 'careers_page' }),
  row('Plain Http Co', 'AB', 'https://plainhttp.example/careers', { linkType: 'careers_page' }),
  row('Tips Co', 'Alberta', 'https://tips.example/job-search-tips/', { linkType: 'careers_page' }),
  row('Sheet Co', 'Alberta', 'https://sheet.example/files/jobs.xlsx', { linkType: 'careers_page' }),
  row('Mobile Ltd', 'Alberta', 'https://ca.linkedin.com/company/mobile-ltd', { linkType: 'linkedin' }),
];

/** The same `All` rows, split by province, as the AB file's per-province sheets. */
function abSheets(): Record<string, CellInput[][]> {
  const prov = (names: string[]) => [HEADER, ...AB_ROWS.filter((r) => typeof r[1] === 'string' && names.includes(r[1]))];
  return {
    All: [HEADER, ...AB_ROWS],
    Alberta: prov(['Alberta', 'AB']),
    Manitoba: prov(['Manitoba', 'MB']),
    'Newfoundland and Labrador': prov(['Newfoundland and Labrador']),
    'Nova Scotia': prov(['Nova Scotia', 'NS']),
    Summary: [['Province', 'Companies'], ['Alberta', 7]],
  };
}

describe('AB layout: All + per-province copies + Summary', () => {
  it('reads only All, never double counts, and dedupes boards across single-job / locale links', async () => {
    const p = await pick(await file(abSheets()));
    expect(p.sheetsRead).toEqual(['All']);
    expect(p.totalRows).toBe(AB_ROWS.length);
    // Workday (2 rows: en-US board + fr-CA single job), SmartRecruiters (oneclick job + careers page),
    // Workable (subdomain job + apply.workable.com job): one board each.
    expect(p.counts.board).toMatchObject({ workday: 1, smartrecruiters: 1, workable: 1, recruitee: 1 });
    expect(p.counts.page).toBe(1); // Plain Http Co (http and https forms are one page)
    expect(p.counts.duplicates).toBe(4);
    expect(p.reviewRows.map((r) => [r.name, r.reason]).sort()).toEqual(
      [
        ['Mobile Ltd', 'job_aggregator'],
        ['Northwind Docs', 'not_a_careers_page'],
        ['Sheet Co', 'not_a_careers_page'],
        ['Tips Co', 'not_a_careers_page'],
      ].sort(),
    );
    const r = await commit(p.token);
    expect(r).toMatchObject({ added: 5, merged: 0, off: 0 });
    expect(repos.companies.findBoard('workday', 'northwind.wd5.northwindcareers')).toMatchObject({ boardRef: 'NorthwindCareers', name: 'Northwind Energy Ltd.', province: 'AB' });
    expect(repos.companies.findBoard('smartrecruiters', 'prairierobotics1')).toMatchObject({ boardRef: 'PrairieRobotics1', province: 'MB' });
    expect(repos.companies.findBoard('workable', 'harbourlabs')).toMatchObject({ watchMode: 'board' });
    expect(repos.companies.findBoard('recruitee', 'icebergdata')).toMatchObject({ watchMode: 'board' });
    // http is upgraded for the page the watcher fetches.
    expect(repos.companies.findEmployer('plain http co')).toMatchObject({ watchMode: 'page', careersUrl: expect.stringMatching(/^https:\/\//) as unknown });
  });

  it('a "not verified" row that is also on All stays on (one verified row is enough)', async () => {
    const nv = [HEADER, row('Harbour Labs', 'NS', 'https://harbourlabs.workable.com/j/ZZ', { linkType: 'workable' }), row('Ghost Co', 'NS', 'https://ghost.example/careers')];
    const p = await pick(await file({ All: [HEADER, ...AB_ROWS], 'Not Verified (page unreachable)': nv }));
    expect(p.sheetsRead).toEqual(['All', 'Not Verified (page unreachable)']);
    expect(p.offRows).toBe(1);
    await commit(p.token);
    expect(repos.companies.findBoard('workable', 'harbourlabs')).toMatchObject({ enabled: true });
    expect(repos.companies.findEmployer('ghost co')).toMatchObject({ enabled: false });
  });
});

// ---------------------------------------------------------------------------------------------
// includeRowIds / includeOff, tokens
// ---------------------------------------------------------------------------------------------

describe('commit options and tokens', () => {
  it('includeRowIds adds exactly the ticked review rows; includeOff switches the off rows on', async () => {
    const nv = [HEADER, row('Ghost Co', 'NS', 'https://ghost.example/careers'), row('Ghost Board', 'NS', 'https://jobs.lever.co/ghostboard')];
    const p = await pick(await file({ All: [HEADER, ...AB_ROWS], 'Not Verified': nv }));
    const tips = p.reviewRows.find((r) => r.name === 'Tips Co')!;
    const r = await commit(p.token, [tips.rowId], true);
    expect(r.off).toBe(0);
    expect(repos.companies.findEmployer('tips co')).toMatchObject({ watchMode: 'page', watchStatus: 'needs_review', watchStatusReason: 'not_a_careers_page', enabled: true });
    expect(repos.companies.findEmployer('sheet co')).toBeNull();
    expect(repos.companies.findEmployer('northwind docs')).toBeNull();
    expect(repos.companies.findEmployer('ghost co')).toMatchObject({ enabled: true });
    expect(repos.companies.findBoard('lever', 'ghostboard')).toMatchObject({ enabled: true });
  });

  it('row ids that are not review rows are ignored', async () => {
    const p = await pick(await file({ All: [HEADER, ...AB_ROWS] }));
    const r = await commit(p.token, [9999, 123456]);
    expect(r.added).toBe(5);
  });

  it('a token is single use, an older pick token dies with a new pick, and expiry is 30 min', async () => {
    const path = await file({ All: [HEADER, ...AB_ROWS] });
    const first = await pick(path);
    const second = await pick(path);
    expect(second.token).not.toBe(first.token);
    await expect(commit(first.token)).rejects.toThrow(/expired/);
    clock += 30 * 60_000; // exactly 30 min: still valid
    await commit(second.token);
    await expect(commit(second.token)).rejects.toThrow(/expired/);
    const third = await pick(path);
    clock += 30 * 60_000 + 1;
    await expect(commit(third.token)).rejects.toThrow(/expired/);
    // A failed pick (wrong type) also leaves no usable pending import.
    const fourth = await pick(path);
    const bad = join(tmp.dir, 'bad.xlsx');
    writeFileSync(bad, 'not a zip');
    await expect(pick(bad)).rejects.toThrow(/FAILED/);
    await expect(commit(fourth.token)).rejects.toThrow(/expired/);
  });
});

// ---------------------------------------------------------------------------------------------
// Merge into existing registry companies
// ---------------------------------------------------------------------------------------------

describe('merge into existing companies', () => {
  it('never changes discoveredVia, the off switch or the archived state', async () => {
    // A board the user switched off; an archived board; a manual page company archived; a seed board.
    const off = repos.companies.upsertBoard({ name: 'Harbour (seed)', atsType: 'workable', boardSlug: 'harbourlabs', discoveredVia: 'seed' });
    repos.companies.updateWatch(off.id, { enabled: false });
    const gone = repos.companies.upsertBoard({ name: 'Iceberg', atsType: 'recruitee', boardSlug: 'icebergdata', discoveredVia: 'adzuna' });
    repos.companies.archive([gone.id], '2026-11-01T00:00:00.000Z');
    const manual = repos.companies.insertWatched({ name: 'Plain Http Co', atsType: 'other', watchMode: 'page', discoveredVia: 'manual', careersUrl: 'https://plainhttp.example/careers', enabled: false });
    expect(manual).not.toBeNull();
    repos.companies.archive([manual!], '2026-11-02T00:00:00.000Z');

    const p = await pick(await file({ All: [HEADER, ...AB_ROWS] }));
    expect(p.counts.alreadyKnown).toBe(3);
    const r = await commit(p.token, [], true);
    expect(r).toMatchObject({ merged: 3, added: 2 });
    expect(repos.companies.get(off.id)).toMatchObject({ enabled: false, discoveredVia: 'seed', archivedAt: null, name: 'Harbour (seed)', province: 'NS' });
    // B5-B02: an aggregator-found Recruitee board starts switched off (`unconfirmed_board`); the import keeps that.
    expect(repos.companies.get(gone.id)).toMatchObject({ discoveredVia: 'adzuna', archivedAt: '2026-11-01T00:00:00.000Z', enabled: false, watchStatusReason: 'unconfirmed_board' });
    expect(repos.companies.get(manual!)).toMatchObject({ discoveredVia: 'manual', enabled: false, archivedAt: '2026-11-02T00:00:00.000Z', province: 'AB' });
    // None of them is polled or watched.
    expect(repos.companies.listActiveBoards('workable')).toEqual([]);
    expect(repos.companies.listActiveBoards('recruitee')).toEqual([]);
    expect(createWatcherStore(core.db.orm).pageCandidate(manual!)).toBeNull();
  });

  it('a re-import changes no company row at all (idempotent), with every review row and the off rows included', async () => {
    const nv = [HEADER, row('Ghost Co', 'NS', 'https://ghost.example/careers')];
    const path = await file({ All: [HEADER, ...AB_ROWS], 'Not Verified': nv });
    const p = await pick(path);
    await commit(p.token, p.reviewRows.map((r) => r.rowId), false);
    const before = snapshot();
    const again = await pick(path);
    expect(again.counts.alreadyKnown).toBe(again.counts.page + 4 + again.counts.needsReview);
    const r = await commit(again.token, again.reviewRows.map((x) => x.rowId), true);
    expect(r.added).toBe(0);
    expect(snapshot()).toEqual(before);
  });

  // B5-A03: three companies ticked from one shared link all merge into the first on a re-import.
  it('B5-A03: re-importing ticked shared-link rows does not copy one company\'s data into another', async () => {
    // Not a /login path: since Fixer S's junk rules (B5-A11) that is `not_a_careers_page`.
    const shared = 'https://portal.example-ats.com/careers';
    const rows = [
      [HEADER, row('Alpha Widgets Ltd.', 'BC', shared, { city: '' }), row('Beta Gadgets Inc.', 'ON', shared, { city: 'Betaville' }), row('Gamma Tools Corp.', 'AB', shared, { city: 'Gammaton' })],
    ][0]!;
    const path = await file({ All: rows });
    const p = await pick(path);
    expect(p.reviewRows.map((r) => r.reason)).toEqual(['shared_link', 'shared_link', 'shared_link']);
    await commit(p.token, p.reviewRows.map((r) => r.rowId));
    expect(repos.companies.findEmployer('alpha widgets ltd')).toMatchObject({ city: null, province: 'BC' });
    const before = snapshot();
    const again = await pick(path);
    await commit(again.token, again.reviewRows.map((r) => r.rowId));
    // Actual: Beta's and Gamma's entries match Alpha by URL, so Alpha gets Beta's city.
    expect(repos.companies.findEmployer('alpha widgets ltd')).toMatchObject({ city: null });
    expect(snapshot()).toEqual(before);
  });

  // B5-A04 (wontfix): old slug-less aggregator employers are outside the watchlist scope; a board row
  // of the same name creates its own board company, and the employer row is left as it was.
  it('B5-A04 (wontfix, pinned): a board row creates its own company next to a slug-less registry employer of the same name', async () => {
    repos.companies.upsertEmployer({ name: 'Iceberg Data', discoveredVia: 'jobbank' });
    const p = await pick(await file({ All: [HEADER, row('Iceberg Data', 'NL', 'https://icebergdata.recruitee.com/')] }));
    expect(p.counts.alreadyKnown).toBe(0);
    await commit(p.token);
    const all = core.db.orm.select().from(company).where(eq(company.nameKey, 'iceberg data')).orderBy(company.id).all();
    expect(all.map((c) => [c.discoveredVia, c.atsType, c.boardSlug])).toEqual([
      ['jobbank', 'other', null],
      ['import', 'recruitee', 'icebergdata'],
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// Discovery's board query and the summary after an import
// ---------------------------------------------------------------------------------------------

describe('after the import', () => {
  it('discovery polls every imported enabled board and no page, off or review company', async () => {
    const nv = [HEADER, row('Ghost Board', 'NS', 'https://jobs.lever.co/ghostboard')];
    const extra = [
      row('Green Co', 'AB', 'https://job-boards.greenhouse.io/greenco/jobs/1'),
      row('Ash Co', 'AB', 'https://jobs.ashbyhq.com/ashco'),
      row('Lev Co', 'AB', 'https://jobs.lever.co/levco/abc/apply'),
    ];
    const p = await pick(await file({ All: [HEADER, ...AB_ROWS, ...extra], 'Not Verified': nv }));
    await commit(p.token, p.reviewRows.map((r) => r.rowId));
    const polled = POLLED_ATS_TYPES.flatMap((a) => repos.companies.listActiveBoards(a).map((b) => `${a}:${b.slug}`)).sort();
    expect(polled).toEqual(
      ['ashby:ashco', 'greenhouse:greenco', 'lever:levco', 'recruitee:icebergdata', 'smartrecruiters:prairierobotics1', 'workable:harbourlabs', 'workday:northwind.wd5.northwindcareers'].sort(),
    );
  });

  it('B5-A01 (duplicate summary handlers): one watchlist.summary handler, agreeing with the table on needsReview', async () => {
    // One archived needs-review page, and one ticked review row with no link at all (no careersUrl).
    const rows = [HEADER, row('No Link Co', 'AB', null), row('Tips Co', 'AB', 'https://tips.example/job-search-tips/')];
    const p = await pick(await file({ All: rows }));
    await commit(p.token, p.reviewRows.map((r) => r.rowId));
    const tips = repos.companies.findEmployer('tips co')!;
    repos.companies.archive([tips.id], '2026-12-01T00:00:00.000Z');
    const m51 = await call<{ needsReview: number }>('watchlist.summary');
    const alerts: IpcHandlers = {};
    registerWatchlistAlertHandlers(alerts, {
      alerts: watch.alerts,
      watcher: { start: () => ({ started: false }) },
      store: createWatcherStore(core.db.orm),
      openExternal: () => Promise.resolve({ opened: false }),
    });
    // Only one handler: the alert handlers no longer register `watchlist.summary`.
    expect(alerts['watchlist.summary']).toBeUndefined();
    const list = await call<{ totals: { needsReview: number } }>('watchlist.list', {});
    // The table's totals and the nav summary must tell the same story.
    expect(m51.needsReview).toBe(list.totals.needsReview);
    expect(m51.needsReview).toBe(2);
  });

  // B5-A13: an archived (404) board looks "OK" on the watchlist and a new link never revives it.
  it('B5-A13: a user-edited link on an archived company is polled / watched again', async () => {
    const p = await pick(await file({ All: [HEADER, row('Iceberg Data', 'NL', 'https://icebergdata.recruitee.com/')] }));
    await commit(p.token);
    const c = repos.companies.findBoard('recruitee', 'icebergdata')!;
    repos.companies.archive([c.id], '2026-12-01T00:00:00.000Z');
    const listed = await call<{ entries: Array<{ watchStatus: string; archivedAt: string | null }> }>('watchlist.list', {});
    // The entry carries archivedAt, which the Status cell shows as "Gone" (StatusCell, e2e).
    expect(listed.entries[0]).toMatchObject({ watchStatus: 'ok', archivedAt: '2026-12-01T00:00:00.000Z' });
    await call('watchlist.update', { companyId: c.id, careersUrl: 'https://icebergdata2.recruitee.com/' });
    expect(repos.companies.listActiveBoards('recruitee').map((b) => b.slug)).toEqual(['icebergdata2']);
  });
});
