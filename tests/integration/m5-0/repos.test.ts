/**
 * M5-0 repositories on a real encrypted DB: discovery's board query (enabled board-mode companies
 * only), the watch fields of `CompanyRepo`, the thin watchlist repos, the settings upgrade for new
 * sources, and the export / wipe coverage of the new tables.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApplicationRepo } from '../../../src/main/applications';
import { createContentRepo } from '../../../src/main/content';
import { initCore, wipeLocalData, type Core } from '../../../src/main/db/bootstrap';
import { createProfileStore } from '../../../src/main/profile';
import { buildExportEntries, collectExportSources, EXPORT_JSON_NAME } from '../../../src/main/db/export';
import { appSetting } from '../../../src/main/db/schema';
import { createDiscoveryRepos, createWatchlistRepos, type DiscoveryRepos, type WatchlistRepos } from '../../../src/main/repos';
import { createSettingsStore } from '../../../src/main/settings/store';
import { POLLED_ATS_TYPES, WatchAlertSchema } from '../../../src/shared/contracts';
import { fakeKeyWrapper, MIGRATIONS_FOLDER, tempDir } from '../../helpers/security-core';

let tmp: { dir: string; cleanup(): void };
let core: Core;
let r: DiscoveryRepos;
let w: WatchlistRepos;
const NOW = '2026-12-08T10:00:00.000Z';

beforeEach(async () => {
  tmp = tempDir('rozgar-m5-0-repos-');
  core = await initCore({ userData: join(tmp.dir, 'userData'), keyWrapper: fakeKeyWrapper(), migrationsFolder: MIGRATIONS_FOLDER, version: '0.0.0-test' });
  r = createDiscoveryRepos(core.db.orm);
  w = createWatchlistRepos(core.db.orm);
});
afterEach(() => {
  core.close();
  tmp.cleanup();
});

const pageCompany = (name: string, extra: Record<string, unknown> = {}) =>
  r.companies.insertWatched({ name, atsType: 'other', watchMode: 'page', discoveredVia: 'import', careersUrl: `https://${name.toLowerCase()}.example.com/careers`, ...extra });

describe('discovery board query (M5)', () => {
  it('returns only enabled, board-mode, non-archived boards', () => {
    const on = r.companies.upsertBoard({ name: 'On', atsType: 'greenhouse', boardSlug: 'on', discoveredVia: 'seed' }).id;
    const off = r.companies.upsertBoard({ name: 'Off', atsType: 'greenhouse', boardSlug: 'off', discoveredVia: 'import' }).id;
    const page = r.companies.upsertBoard({ name: 'Page', atsType: 'greenhouse', boardSlug: 'page', discoveredVia: 'import' }).id;
    const gone = r.companies.upsertBoard({ name: 'Gone', atsType: 'greenhouse', boardSlug: 'gone', discoveredVia: 'seed' }).id;
    expect(r.companies.updateWatch(off, { enabled: false })?.enabled).toBe(false);
    expect(r.companies.updateWatch(page, { watchMode: 'page', careersUrl: 'https://page.example.com/jobs' })?.watchMode).toBe('page');
    r.companies.archive([gone], NOW);
    pageCompany('Pagey');
    expect(r.companies.listActiveBoards('greenhouse').map((b) => b.id)).toEqual([on]);
    // Switching back on makes it pollable again.
    r.companies.updateWatch(off, { enabled: true });
    expect(r.companies.listActiveBoards('greenhouse').map((b) => b.id).sort()).toEqual([on, off].sort());
  });

  it('covers all seven API board types and hands out boardRef', () => {
    const inputs = [
      { atsType: 'greenhouse', boardSlug: 'gh', boardRef: null },
      { atsType: 'lever', boardSlug: 'lv', boardRef: null },
      { atsType: 'ashby', boardSlug: 'ab', boardRef: null },
      { atsType: 'smartrecruiters', boardSlug: 'bantrelco1', boardRef: 'BantrelCo1' },
      { atsType: 'workable', boardSlug: 'cntral', boardRef: null },
      { atsType: 'recruitee', boardSlug: 'acme', boardRef: null },
      { atsType: 'workday', boardSlug: 'altagas.wd3.altagas', boardRef: 'AltaGas' },
    ] as const;
    for (const i of inputs) r.companies.upsertBoard({ name: i.boardSlug, discoveredVia: 'import', ...i });
    for (const ats of POLLED_ATS_TYPES) {
      const [b] = r.companies.listActiveBoards(ats);
      const want = inputs.find((i) => i.atsType === ats)!;
      expect(b).toMatchObject({ atsType: ats, slug: want.boardSlug, ref: want.boardRef });
    }
    // A board seen without its ref gets it from the first source that knows it; an invalid ref is refused.
    r.companies.upsertBoard({ name: 'X', atsType: 'workday', boardSlug: 'x.wd1.site', discoveredVia: 'adzuna' });
    r.companies.upsertBoard({ name: 'X', atsType: 'workday', boardSlug: 'x.wd1.site', boardRef: 'Site', discoveredVia: 'import' });
    expect(r.companies.findBoard('workday', 'x.wd1.site')?.boardRef).toBe('Site');
    expect(() => r.companies.upsertBoard({ name: 'Y', atsType: 'workday', boardSlug: 'y.wd1.site', boardRef: '../x', discoveredVia: 'import' })).toThrow();
  });

  it('the backlog carries the new types and boardRef', () => {
    expect(r.backlog.add([{ name: 'Alta', atsType: 'workday', boardSlug: 'altagas.wd3.altagas', boardRef: 'AltaGas', discoveredVia: 'adzuna' }], NOW, 10)).toBe(1);
    expect(r.backlog.add([{ name: 'Bad', atsType: 'workday', boardSlug: 'bad.wd3.x', boardRef: 'a/b', discoveredVia: 'adzuna' }], NOW, 10)).toBe(0);
    expect(r.backlog.oldest(5)).toEqual([{ atsType: 'workday', boardSlug: 'altagas.wd3.altagas', boardRef: 'AltaGas', name: 'Alta', discoveredVia: 'adzuna' }]);
  });
});

describe('CompanyRepo watch fields', () => {
  it('insertWatched validates against CompanySchema and the unique indexes', () => {
    const id = pageCompany('Acme', { province: 'ON', city: 'Toronto', linkTypeHint: 'careers_page', website: 'http://acme.example.com' })!;
    expect(r.companies.get(id)).toMatchObject({ name: 'Acme', nameKey: 'acme', watchMode: 'page', enabled: true, watchStatus: 'ok', province: 'ON', discoveredVia: 'import' });
    // Same slug-less name key: conflict -> null.
    expect(pageCompany('ACME')).toBeNull();
    expect(pageCompany('Bad', { careersUrl: 'javascript:alert(1)' })).toBeNull();
    expect(pageCompany('Bad2', { province: 'Ontario' })).toBeNull();
    expect(pageCompany('   ')).toBeNull();
    const off = pageCompany('Off', { enabled: false, watchStatus: 'needs_review', watchStatusReason: 'shared_link' })!;
    expect(r.companies.get(off)).toMatchObject({ enabled: false, watchStatus: 'needs_review', watchStatusReason: 'shared_link' });
    expect(r.companies.findEmployer('acme')?.id).toBe(id);
  });

  it('updateWatch refuses invalid values and board conflicts', () => {
    const a = r.companies.upsertBoard({ name: 'A', atsType: 'greenhouse', boardSlug: 'a', discoveredVia: 'seed' }).id;
    const p = pageCompany('Pagey')!;
    expect(r.companies.updateWatch(p, { careersUrl: 'https://127.0.0.1/' })).toBeNull();
    expect(r.companies.updateWatch(p, { watchStatusReason: 'bogus' as never })).toBeNull();
    // Turning the page into the same board as `a` hits the unique index.
    expect(r.companies.updateWatch(p, { atsType: 'greenhouse', boardSlug: 'a', watchMode: 'board' })).toBeNull();
    expect(r.companies.updateWatch(p, { atsType: 'greenhouse', boardSlug: 'pagey', watchMode: 'board' })).toMatchObject({ boardSlug: 'pagey', watchMode: 'board' });
    expect(r.companies.updateWatch(999, { enabled: false })).toBeNull();
    expect(r.companies.get(a)?.enabled).toBe(true);
  });

  it('fillEmpty only fills null fields', () => {
    const id = pageCompany('Acme', { province: 'ON' })!;
    expect(r.companies.fillEmpty(id, { province: 'BC', city: 'Toronto', website: 'https://acme.example.com' })).toBe(2);
    expect(r.companies.get(id)).toMatchObject({ province: 'ON', city: 'Toronto', website: 'https://acme.example.com' });
    expect(r.companies.fillEmpty(id, { city: 'Ottawa' })).toBe(0);
    expect(r.companies.fillEmpty(id, { linkTypeHint: 'x'.repeat(41) })).toBe(0);
  });

  it('listWatchlist holds imported and manual companies only', () => {
    r.companies.upsertBoard({ name: 'Seeded', atsType: 'greenhouse', boardSlug: 'seeded', discoveredVia: 'seed' });
    const id = pageCompany('Acme')!;
    expect(r.companies.listWatchlist().map((c) => c.id)).toEqual([id]);
  });
});

describe('watchlist repos', () => {
  it('watch_page: save / get / update / remove; lines capped', () => {
    const id = pageCompany('Acme')!;
    expect(w.pages.get(id)).toBeNull();
    w.pages.save(id, { url: 'https://acme.example.com/careers', lines: Array.from({ length: 3100 }, (_, i) => `line ${i}`), contentHash: 'h1', lastCheckedAt: NOW, lastStatus: 200 });
    const s = w.pages.get(id)!;
    expect(s).toMatchObject({ url: 'https://acme.example.com/careers', contentHash: 'h1', lastStatus: 200, consecutiveFailures: 0, etag: null, suggestedAts: null });
    expect(s.lines).toHaveLength(3000);
    w.pages.save(id, { url: 'https://acme.example.com/careers', consecutiveFailures: 2, lastStatus: null, suggestedAts: 'greenhouse', suggestedSlug: 'acme' });
    expect(w.pages.get(id)).toMatchObject({ contentHash: 'h1', consecutiveFailures: 2, lastStatus: null, suggestedAts: 'greenhouse', suggestedSlug: 'acme' });
    expect(w.pages.getMany([id, 999]).size).toBe(1);
    w.pages.remove(id);
    expect(w.pages.get(id)).toBeNull();
  });

  it('watch_alert: insert (capped), merge, list with company, dismiss, counts', () => {
    const a = pageCompany('Acme', { province: 'ON', city: 'Toronto' })!;
    const b = pageCompany('Beta')!;
    const id1 = w.alerts.insert({ companyId: a, url: 'https://acme.example.com/careers', detectedAt: NOW, lines: [...Array<string>(12).fill('Developer'), 'x'.repeat(300)] });
    const id2 = w.alerts.insert({ companyId: b, url: 'https://beta.example.com/careers', detectedAt: NOW, lines: ['Data Engineer', '  '] });
    expect(w.alerts.latestOpen(a)).toMatchObject({ id: id1 });
    const list = w.alerts.list({ limit: 10 });
    expect(list.map((x) => x.id)).toEqual([id2, id1]);
    for (const x of list) expect(WatchAlertSchema.safeParse(x).success).toBe(true);
    expect(list[1]).toMatchObject({ companyName: 'Acme', province: 'ON', city: 'Toronto' });
    expect(list[1]!.lines).toHaveLength(10);
    expect(list[0]!.lines).toEqual(['Data Engineer']);
    w.alerts.update(id1, { detectedAt: '2026-12-08T11:00:00.000Z', lines: ['Senior Backend Developer', 'x'.repeat(250)] });
    expect(w.alerts.list({ limit: 10, beforeId: id2 })[0]).toMatchObject({ id: id1, detectedAt: '2026-12-08T11:00:00.000Z', lines: ['Senior Backend Developer', 'x'.repeat(200)] });
    expect(w.alerts.unreadCount()).toBe(2);
    expect(w.alerts.unreadByCompany([a, b])).toEqual(new Map([[a, 1], [b, 1]]));
    expect(w.alerts.dismiss([id1, 999], NOW)).toBe(1);
    expect(w.alerts.dismiss([id1], NOW)).toBe(0);
    expect(w.alerts.latestOpen(a)).toBeNull();
    expect(w.alerts.list({ limit: 10 }).map((x) => x.id)).toEqual([id2]);
    expect(w.alerts.list({ limit: 10, includeDismissed: true })).toHaveLength(2);
    expect(w.alerts.dismissAll(NOW)).toBe(1);
    expect(w.alerts.unreadCount()).toBe(0);
  });

  it('watch rows go with their company (FK cascade)', () => {
    const id = pageCompany('Acme')!;
    w.pages.save(id, { url: 'https://acme.example.com/careers' });
    w.alerts.insert({ companyId: id, url: 'https://acme.example.com/careers', detectedAt: NOW, lines: ['Developer'] });
    core.db.sqlite.prepare('DELETE FROM company WHERE id = ?').run(id);
    expect(w.pages.get(id)).toBeNull();
    expect(w.alerts.unreadCount()).toBe(0);
  });

  it('import_batch: base names only, counts as JSON', () => {
    const id = w.imports.create({ fileName: 'companies.xlsx', counts: { added: 0 }, importedAt: NOW });
    w.imports.setCounts(id, { added: 3, merged: 1 });
    expect(w.imports.get(id)).toEqual({ id, fileName: 'companies.xlsx', importedAt: NOW, counts: { added: 3, merged: 1 } });
    expect(() => w.imports.create({ fileName: '/Users/me/companies.xlsx', counts: {} })).toThrow();
    expect(() => w.imports.create({ fileName: '..\\x.csv', counts: {} })).toThrow();
    expect(w.imports.list().map((b) => b.id)).toEqual([id]);
  });

  it('robots_cache: per lower-cased host, replace and prune', () => {
    w.robots.put({ host: 'Acme.Example.com', fetchedAt: NOW, rules: { disallow: ['/private'] } });
    expect(w.robots.get('acme.example.com')).toEqual({ host: 'acme.example.com', fetchedAt: NOW, rules: { disallow: ['/private'] } });
    w.robots.put({ host: 'acme.example.com', fetchedAt: '2026-12-09T10:00:00.000Z', rules: {} });
    expect(w.robots.get('ACME.example.com')?.fetchedAt).toBe('2026-12-09T10:00:00.000Z');
    w.robots.put({ host: 'old.example.com', fetchedAt: '2026-11-01T00:00:00.000Z', rules: {} });
    expect(w.robots.prune('2026-12-01T00:00:00.000Z')).toBe(1);
    expect(w.robots.get('old.example.com')).toBeNull();
  });
});

describe('settings (M5)', () => {
  it('a stored discovery section from before the M5 sources keeps its values; the new sources get defaults', () => {
    const old = {
      scheduleTimes: ['07:30'],
      runAtLogin: true,
      sources: { greenhouse: { enabled: false }, lever: { enabled: true }, ashby: { enabled: true }, adzuna: { enabled: true }, jooble: { enabled: false }, jobbank: { enabled: false } },
      dailySoftCap: 7,
      minMatchScore: 70,
      companyCooldownDays: 30,
      filters: {},
      searches: [{ label: 'Dev', keywords: ['developer'], roleFamily: 'tech', provinces: ['ON'], remoteCanadaOk: true }],
    };
    core.db.orm.insert(appSetting).values({ key: 'settings.discovery', value: old, updatedAt: NOW }).run();
    const s = createSettingsStore(core.db.orm).get().discovery;
    expect(s).toMatchObject({ scheduleTimes: ['07:30'], runAtLogin: true, dailySoftCap: 7, searches: old.searches });
    expect(s.sources.greenhouse).toEqual({ enabled: false });
    expect(s.sources.workday).toEqual({ enabled: true });
  });

  it('the watchlist section is stored and read back', () => {
    const store = createSettingsStore(core.db.orm);
    store.set({ watchlist: { pageChecksEnabled: false, pageCheckIntervalHours: 48, extraKeywords: ['rust', 'golang'] } });
    expect(createSettingsStore(core.db.orm).get().watchlist).toEqual({ pageChecksEnabled: false, pageCheckIntervalHours: 48, extraKeywords: ['rust', 'golang'] });
  });
});

describe('export and wipe cover the new tables', () => {
  it('the export holds the watchlist, alerts and import history, but no watcher caches', () => {
    const batch = w.imports.create({ fileName: 'companies.xlsx', counts: { added: 1 } });
    const id = pageCompany('Acme', { importBatchId: batch })!;
    r.companies.upsertBoard({ name: 'Seeded', atsType: 'greenhouse', boardSlug: 'seeded', discoveredVia: 'seed' });
    w.pages.save(id, { url: 'https://acme.example.com/careers', lines: ['PAGE-CACHE-LINE-77'] });
    w.robots.put({ host: 'acme.example.com', fetchedAt: NOW, rules: { marker: 'ROBOTS-CACHE-88' } });
    w.alerts.insert({ companyId: id, url: 'https://acme.example.com/careers', detectedAt: NOW, lines: ['Senior Backend Developer'] });
    const src = collectExportSources({
      appVersion: '1',
      settings: core.settings,
      profile: createProfileStore({ orm: core.db.orm, cipher: core.fieldCipher }),
      content: createContentRepo(core.db.orm),
      applications: createApplicationRepo(core.db.orm, core.fieldCipher),
      jobs: r.jobs,
      artifactsDir: join(tmp.dir, 'missing'),
      watchlist: { companies: r.companies, alerts: w.alerts, imports: w.imports },
    });
    const entries = buildExportEntries(src);
    const text = new TextDecoder().decode(entries.find((e) => e.name === EXPORT_JSON_NAME)!.data);
    const json = JSON.parse(text) as { version: number; watchlist: { companies: Array<{ name: string }>; alerts: Array<{ lines: string[] }>; imports: Array<{ fileName: string }> } };
    expect(json.version).toBe(4);
    expect(json.watchlist.companies.map((c) => c.name)).toEqual(['Acme']);
    expect(json.watchlist.alerts[0]!.lines).toEqual(['Senior Backend Developer']);
    expect(json.watchlist.imports.map((b) => b.fileName)).toEqual(['companies.xlsx']);
    expect(text).not.toContain('PAGE-CACHE-LINE-77');
    expect(text).not.toContain('ROBOTS-CACHE-88');
  });

  it('wipe deletes the database that holds them', async () => {
    const id = pageCompany('Acme')!;
    w.alerts.insert({ companyId: id, url: 'https://acme.example.com/careers', detectedAt: NOW, lines: ['Developer'] });
    w.imports.create({ fileName: 'companies.xlsx', counts: {} });
    w.robots.put({ host: 'acme.example.com', fetchedAt: NOW, rules: {} });
    const paths = core.paths;
    core.close();
    await wipeLocalData(paths, core.secrets, {});
    expect(existsSync(paths.dbFile)).toBe(false);
    core = await initCore({ userData: paths.userData, keyWrapper: fakeKeyWrapper(), migrationsFolder: MIGRATIONS_FOLDER, version: '0.0.0-test' });
    for (const t of ['company', 'watch_page', 'watch_alert', 'import_batch', 'robots_cache']) {
      expect(core.db.sqlite.prepare(`SELECT count(*) AS n FROM ${t}`).get(), t).toEqual({ n: 0 });
    }
  });
});
