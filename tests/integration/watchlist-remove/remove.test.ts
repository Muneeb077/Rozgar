/**
 * `watchlist.remove` on a real encrypted DB: a removed company leaves the watchlist, is no longer
 * polled or watched, its postings are hidden (jobs already applied to stay), discovery never adds it
 * back from a job ad, and importing it again restores it. Every company and URL is synthetic.
 */
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initCore, type Core } from '../../../src/main/db/bootstrap';
import { job, watchAlert } from '../../../src/main/db/schema';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { createDiscoveryRepos, createWatchlistRepos, type DiscoveryRepos, type WatchlistRepos } from '../../../src/main/repos';
import { registerWatchlistHandlers } from '../../../src/main/watchlist/handlers';
import { createWatchlistImporter, type WatchlistImporter } from '../../../src/main/watchlist/import';
import { createWatchlistService } from '../../../src/main/watchlist/service';
import { WatchlistListResultSchema } from '../../../src/shared/contracts';
import { makeJob } from '../../helpers/discovery-db';
import { fakeKeyWrapper, MIGRATIONS_FOLDER, tempDir } from '../../helpers/security-core';

let tmp: { dir: string; cleanup(): void };
let core: Core;
let repos: DiscoveryRepos;
let watch: WatchlistRepos;
let importer: WatchlistImporter;
let handlers: IpcHandlers;
const event = { sender: null } as unknown as IpcSenderEvent;

beforeEach(async () => {
  tmp = tempDir('rozgar-wl-remove-');
  core = await initCore({ userData: join(tmp.dir, 'userData'), keyWrapper: fakeKeyWrapper(), migrationsFolder: MIGRATIONS_FOLDER, version: '0.0.0-test' });
  repos = createDiscoveryRepos(core.db.orm);
  watch = createWatchlistRepos(core.db.orm);
  importer = createWatchlistImporter({ orm: core.db.orm, companies: repos.companies, imports: watch.imports });
  handlers = {};
  registerWatchlistHandlers(handlers, {
    importer,
    service: createWatchlistService({ orm: core.db.orm, companies: repos.companies, repos: watch }),
    pickFile: () => Promise.resolve(null),
  });
});
afterEach(() => {
  core.close();
  tmp.cleanup();
});

async function dispatch(channel: string, input?: unknown) {
  return createIpcRouter({ handlers, isTrustedSender: () => true }).dispatch(channel, event, input);
}
async function call<T = unknown>(channel: string, input?: unknown): Promise<T> {
  const r = await dispatch(channel, input);
  if (!r.ok) throw new Error(`${channel}: ${r.error.code} ${r.error.message}`);
  return r.data as T;
}
const listNames = async () => WatchlistListResultSchema.parse(await call('watchlist.list', {})).entries.map((e) => e.name);

function seed() {
  const board = repos.companies.insertWatched({ name: 'Acme', atsType: 'greenhouse', boardSlug: 'acme', watchMode: 'board', discoveredVia: 'import' })!;
  const page = repos.companies.insertWatched({ name: 'Page Co', atsType: 'other', watchMode: 'page', careersUrl: 'https://page-co.example/careers', discoveredVia: 'import' })!;
  const keep = repos.companies.insertWatched({ name: 'Keep Co', atsType: 'lever', boardSlug: 'keepco', watchMode: 'board', discoveredVia: 'import' })!;
  const now = new Date().toISOString();
  repos.jobs.upsertMany(
    [
      { job: makeJob({ externalId: 'open1', title: 'Software Developer' }), companyId: board },
      { job: makeJob({ externalId: 'applied1', title: 'Backend Developer' }), companyId: board },
      { job: makeJob({ externalId: 'keep1', title: 'Data Engineer', url: 'https://boards.greenhouse.io/keepco/jobs/keep1', boardSlug: 'keepco' }), companyId: keep },
    ],
    now,
  );
  core.db.orm.update(job).set({ reviewState: 'applied' }).where(eq(job.externalId, 'applied1')).run();
  core.db.orm.insert(watchAlert).values({ companyId: page, url: 'https://page-co.example/careers', detectedAt: now, linesJson: ['Senior Developer'] }).run();
  return { board, page, keep };
}

describe('watchlist.remove', () => {
  it('takes companies off the watchlist, stops polling and watching them and drops their alerts', async () => {
    const { board, page } = seed();
    expect(await listNames()).toEqual(['Acme', 'Keep Co', 'Page Co']);
    expect(watch.alerts.unreadCount()).toBe(1);

    expect(await call('watchlist.remove', { companyIds: [board, page] })).toEqual({ removed: 2 });

    expect(await listNames()).toEqual(['Keep Co']);
    const listed = WatchlistListResultSchema.parse(await call('watchlist.list', {}));
    expect(listed.totals.all).toBe(1);
    expect(repos.companies.listActiveBoards('greenhouse').map((b) => b.slug)).toEqual([]);
    expect(repos.companies.listActiveBoards('lever').map((b) => b.slug)).toEqual(['keepco']);
    expect(watch.alerts.unreadCount()).toBe(0);
    expect(repos.companies.removedIds()).toEqual(new Set([board, page]));
    expect(repos.companies.listWatchlist().map((c) => c.name)).toEqual(['Keep Co']);
  });

  it('hides the postings of a removed company, except jobs already applied to; none are queue candidates', async () => {
    const { board } = seed();
    await call('watchlist.remove', { companyIds: [board] });
    const titles = repos.jobs.list({}).items.map((i) => i.job.title).sort();
    expect(titles).toEqual(['Backend Developer', 'Data Engineer']);
    const candidates = repos.jobs.queueCandidates('2000-01-01T00:00:00.000Z', 100).map((c) => c.record.title);
    expect(candidates).toEqual(['Data Engineer']);
  });

  it('discovery never adds a removed board back from a job ad', async () => {
    const { board } = seed();
    await call('watchlist.remove', { companyIds: [board] });
    const r = repos.companies.upsertBoard({ name: 'Acme', atsType: 'greenhouse', boardSlug: 'acme', discoveredVia: 'adzuna' }, { restoreArchived: true });
    expect(r).toEqual({ id: board, created: false, restored: false });
    expect(repos.companies.get(board)?.removedAt).not.toBeNull();
    expect(await listNames()).not.toContain('Acme');
  });

  it('a second remove, an unknown id or an edit of a removed company changes nothing', async () => {
    const { board } = seed();
    await call('watchlist.remove', { companyIds: [board] });
    expect(await call('watchlist.remove', { companyIds: [board, 999_999] })).toEqual({ removed: 0 });
    expect(await dispatch('watchlist.update', { companyId: board, enabled: true })).toMatchObject({ ok: false, error: { code: 'FAILED' } });
    expect(repos.companies.get(board)?.enabled).toBe(false);
  });

  it('rejects an empty or invalid request', async () => {
    expect(await dispatch('watchlist.remove', { companyIds: [] })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    expect(await dispatch('watchlist.remove', { companyIds: ['1'] })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    expect(await dispatch('watchlist.remove', {})).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
  });

  it('importing a removed company again restores it, switched on', async () => {
    const { board } = seed();
    await call('watchlist.remove', { companyIds: [board] });
    const preview = importer.previewSheets('again.csv', [
      {
        name: 'CSV',
        rows: [
          ['Company Name', 'Careers / Job Board Link'],
          ['Acme', 'https://boards.greenhouse.io/acme'],
        ],
      },
    ]);
    const result = importer.commit({ token: preview.token, includeRowIds: [], includeOff: false });
    expect(result.merged).toBe(1);
    const restored = repos.companies.get(board)!;
    expect(restored.removedAt).toBeNull();
    expect(restored.enabled).toBe(true);
    expect(await listNames()).toContain('Acme');
    expect(repos.companies.listActiveBoards('greenhouse').map((b) => b.slug)).toEqual(['acme']);
  });
});
