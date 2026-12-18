/**
 * M5 Tester B — the `watchlist.*` IPC surface (validation, cursors, tokens, archived / board / disabled
 * companies, stored links) and the data lifecycle of the new tables (no raw HTML stored, logs carry
 * host + status only, export holds the watchlist, robots cache bounds).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { createRateLimiter } from '../../../src/main/net';
import { collectExportSources } from '../../../src/main/db/export';
import { createWatchlistImporter } from '../../../src/main/watchlist/import';
import { registerWatchlistAlertHandlers } from '../../../src/main/watchlist/alerts-handlers';
import { registerWatchlistHandlers } from '../../../src/main/watchlist/handlers';
import { createWatchlistService } from '../../../src/main/watchlist/service';
import { createWatcherHttpClient } from '../../../src/main/watcher/client';
import { IPC_CHANNEL_NAMES, channels as IpcContract } from '../../../src/shared/contracts';
import { fakeResolver, fakeTransport, PUBLIC_IP } from '../../helpers/fake-transport';
import { careersHtml, watcherEnv, type WatcherEnv } from '../../unit/m5-3/watcher-env';
import { HEADER, inProcessHost, row, workbook } from '../../unit/m5-1/helpers';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let env: WatcherEnv;
let handlers: IpcHandlers;
let picked: string | null = null;
let fileDir: string;
const opened: string[] = [];

beforeEach(async () => {
  env = await watcherEnv();
  opened.length = 0;
  fileDir = mkdtempSync(join(tmpdir(), 'rozgar-m5-tb-ipc-'));
  handlers = {};
  const watcher = env.watcher();
  registerWatchlistHandlers(handlers, {
    importer: createWatchlistImporter({ orm: env.t.db.orm, companies: env.repos.companies, imports: env.watch.imports, excelHost: inProcessHost() }),
    service: createWatchlistService({ orm: env.t.db.orm, companies: env.repos.companies, repos: env.watch }),
    pickFile: () => Promise.resolve(picked),
  });
  registerWatchlistAlertHandlers(handlers, {
    alerts: env.watch.alerts,
    watcher,
    store: env.store,
    openExternal: (url) => {
      opened.push(url);
      return Promise.resolve({ opened: true });
    },
  });
});
afterEach(() => {
  env.cleanup();
  rmSync(fileDir, { recursive: true, force: true });
});

const dispatch = (channel: string, input?: unknown) =>
  createIpcRouter({ handlers, isTrustedSender: () => true, onInternalError: () => undefined }).dispatch(channel, { sender: null } as unknown as IpcSenderEvent, input);

describe('no watchlist channel takes a path, and only update takes a URL', () => {
  it('the input schemas of every watchlist.* channel', () => {
    const channels = IPC_CHANNEL_NAMES.filter((c) => c.startsWith('watchlist.'));
    expect(channels).toHaveLength(10);
    for (const c of channels) {
      const schema = (IpcContract as Record<string, { input: { safeParse(v: unknown): { success: boolean } } }>)[c]!.input;
      for (const probe of [{ path: '/etc/passwd' }, { url: 'https://evil.example/' }, { file: 'x' }, { companyId: 1, url: 'https://evil.example/' }]) {
        expect(schema.safeParse(probe).success, `${c} ${JSON.stringify(probe)}`).toBe(false);
      }
    }
  });

  it('update refuses dangerous or internal links', async () => {
    const id = env.addPage('Acme', 'https://acme.example.com/careers');
    for (const careersUrl of [
      'javascript:alert(1)',
      'file:///etc/passwd',
      'data:text/html,x',
      'https://localhost/',
      'https://127.0.0.1/',
      'https://169.254.169.254/latest/meta-data/',
      'https://[::1]/',
      'https://10.0.0.1/',
      'https://router.local/',
      'https://user:pw@acme.example.com/',
      `https://${'a'.repeat(2100)}.example/`,
    ]) {
      expect(await dispatch('watchlist.update', { companyId: id, careersUrl }), careersUrl).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    }
    expect(env.repos.companies.get(id)!.careersUrl).toBe('https://acme.example.com/careers');
  });

  it('an edited link to an IP literal / port / LinkedIn is stored for review and never requested', async () => {
    const ids = [env.addPage('A', 'https://a.example.com/'), env.addPage('B', 'https://b.example.com/'), env.addPage('C', 'https://c.example.com/')];
    const links = [`https://${PUBLIC_IP}/careers`, 'https://b.example.com:8443/careers', 'https://www.linkedin.com/company/c/jobs'];
    for (let i = 0; i < 3; i++) expect(await dispatch('watchlist.update', { companyId: ids[i], careersUrl: links[i] })).toMatchObject({ ok: true });
    const ft = fakeTransport({});
    const http = createWatcherHttpClient({ version: '0', transport: ft.transport, resolver: fakeResolver({ 'b.example.com': PUBLIC_IP, 'www.linkedin.com': PUBLIC_IP }), rateLimiter: createRateLimiter({ defaults: { capacity: 100, refillPerSecond: 100 } }) });
    await env.watcher({ http }).run('manual');
    expect(ft.requests.filter((r) => r.url.pathname !== '/robots.txt')).toEqual([]);
    expect(ft.requests.every((r) => r.url.port === '' && r.url.hostname === 'b.example.com')).toBe(true);
  });
});

describe('ids, cursors and tokens', () => {
  it('oversized arrays are refused', async () => {
    expect(await dispatch('watchlist.alertsDismiss', { ids: Array.from({ length: 501 }, (_, i) => i + 1) })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    expect(await dispatch('watchlist.importCommit', { token: 'A'.repeat(32), includeRowIds: Array.from({ length: 100_000 }, (_, i) => i), includeOff: false })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_INPUT' },
    });
    expect(await dispatch('watchlist.alertsDismiss', { all: true, ids: [1] })).toMatchObject({ ok: false });
  });

  it('tampered cursors are refused, never turned into SQL', async () => {
    for (const cursor of ['o:-1', 'o:1e5', "o:1' OR 1=1 --", 'a5', 'o:99999999', '']) {
      const r = await dispatch('watchlist.list', { cursor });
      expect(r.ok, cursor).toBe(false);
    }
    for (const cursor of ['o:5', 'a0', 'a-1', 'a99999999999999999', 'a1;DROP TABLE watch_alert']) {
      const r = await dispatch('watchlist.alertsList', { cursor });
      expect(r.ok, cursor).toBe(false);
    }
    expect(await dispatch('watchlist.list', { cursor: 'o:9999999' })).toMatchObject({ ok: true, data: { entries: [] } });
  });

  it('an import token works once, and an older token dies when a new file is picked', async () => {
    const file = join(fileDir, 'a.xlsx');
    writeFileSync(file, await workbook({ All: [HEADER, row('Tok Co', 'ON', 'https://tok.example/careers')] }));
    picked = file;
    const first = await dispatch('watchlist.importPick');
    const second = await dispatch('watchlist.importPick');
    const t1 = (first as { data: { token: string } }).data.token;
    const t2 = (second as { data: { token: string } }).data.token;
    expect(t1).not.toBe(t2);
    expect(await dispatch('watchlist.importCommit', { token: t1, includeRowIds: [], includeOff: false })).toMatchObject({ ok: false, error: { code: 'FAILED' } });
    expect(await dispatch('watchlist.importCommit', { token: t2, includeRowIds: [], includeOff: false })).toMatchObject({ ok: true, data: { added: 1 } });
    expect(await dispatch('watchlist.importCommit', { token: t2, includeRowIds: [], includeOff: false })).toMatchObject({ ok: false, error: { code: 'FAILED' } });
  });

  it('checkNow on an archived, disabled or board company starts nothing and requests nothing', async () => {
    const archived = env.addPage('Arch', 'https://arch.example.com/careers', { archived: true });
    const off = env.addPage('Off', 'https://off.example.com/careers', { enabled: false });
    const board = env.addPage('Board', 'https://boards.greenhouse.io/acme', { watchMode: 'board', atsType: 'greenhouse', boardSlug: 'acme' });
    for (const companyId of [archived, off, board, 999_999]) expect(await dispatch('watchlist.checkNow', { companyId })).toEqual({ ok: true, data: { started: false } });
    expect(env.pages.requests).toEqual([]);
  });

  it('acceptSuggestion without a stored suggestion, or for a board / unknown company, changes nothing', async () => {
    const page = env.addPage('P', 'https://p.example.com/careers');
    const board = env.addPage('Board', 'https://boards.greenhouse.io/acme', { watchMode: 'board', atsType: 'greenhouse', boardSlug: 'acme' });
    for (const companyId of [page, board, 999_999]) expect(await dispatch('watchlist.acceptSuggestion', { companyId })).toMatchObject({ ok: false, error: { code: 'FAILED' } });
    expect(env.repos.companies.get(page)!.watchMode).toBe('page');
  });
});

describe('data lifecycle', () => {
  it('no raw HTML is stored, and logs carry the host and status only (no page text, no query strings)', async () => {
    const logged: unknown[] = [];
    const log = { info: (...a: unknown[]) => logged.push(a), warn: (...a: unknown[]) => logged.push(a), error: (...a: unknown[]) => logged.push(a), debug: (...a: unknown[]) => logged.push(a), child: () => log };
    const url = 'https://logs.example.com/careers?token=QUERYSECRET42&utm=x';
    env.addPage('Logs', url);
    const html = (extra: string) => careersHtml(['Backend Developer', extra]).replace('</body>', '<script>var SCRIPTCANARY = 1;</script><!-- COMMENTCANARY --></body>');
    let body = html('Platform Engineer');
    const ft = fakeTransport({
      'logs.example.com/careers': () => ({ status: 200, headers: { 'content-type': 'text/html' }, body }),
      'logs.example.com/robots.txt': { status: 404 },
    });
    const http = createWatcherHttpClient({ version: '0', transport: ft.transport, resolver: fakeResolver({ 'logs.example.com': PUBLIC_IP }), rateLimiter: createRateLimiter({ defaults: { capacity: 100, refillPerSecond: 100 } }), log: log as never });
    await env.watcher({ http, log: log as never }).run('manual');
    env.advance(48 * 3_600_000);
    body = html('PAGETEXTCANARY Senior Software Engineer');
    await env.watcher({ http, log: log as never }).run('manual');
    expect(env.watch.alerts.list({ includeDismissed: true, limit: 5 })).toHaveLength(1);

    const text = JSON.stringify(logged);
    expect(text).toContain('logs.example.com');
    expect(text).not.toMatch(/QUERYSECRET42|PAGETEXTCANARY|Backend Developer|\/careers/);

    const dump = JSON.stringify(env.t.db.orm.all(sql`SELECT * FROM watch_page`)) + JSON.stringify(env.t.db.orm.all(sql`SELECT * FROM watch_alert`));
    expect(dump).not.toMatch(/SCRIPTCANARY|COMMENTCANARY|<script|<li|<a |<body|<!doctype/i);
  });

  it('the export holds every alert (past 500) and the import history with base names only', () => {
    const id = env.addPage('Exp', 'https://exp.example.com/careers');
    for (let i = 0; i < 520; i++) env.watch.alerts.insert({ companyId: id, url: 'https://exp.example.com/careers', detectedAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), lines: [`Engineer ${i}`] });
    env.watch.imports.create({ fileName: 'companies.xlsx', counts: {} });
    const src = collectExportSources({
      appVersion: '0',
      settings: { get: () => env.settings },
      profile: { get: () => ({}) as never },
      content: { list: () => [], getTemplate: () => null },
      applications: { list: () => [], draft: () => null },
      jobs: { get: () => null },
      artifactsDir: fileDir,
      watchlist: { companies: env.repos.companies, alerts: env.watch.alerts, imports: env.watch.imports },
    });
    expect(src.watchlist!.alerts).toHaveLength(520);
    expect(src.watchlist!.imports.map((i) => i.fileName)).toEqual(['companies.xlsx']);
    expect(JSON.stringify(src.watchlist)).not.toMatch(/lines_json|robots|etag/i);
  });

  // B5-B07: `RobotsCacheRepo.prune` exists but nothing calls it, so `robots_cache` keeps one row per host
  // ever checked (up to 1,000 rules x 500 chars each) forever, including hosts no longer watched.
  it('B5-B07: stale robots_cache rows (older than the 7-day cache) are pruned by a watcher run', async () => {
    env.watch.robots.put({ host: 'gone.example.com', fetchedAt: new Date(env.now().getTime() - 60 * 86_400_000).toISOString(), rules: { v: 1, rules: [[false, '/x'.repeat(240)]] } });
    env.addPage('Live', 'https://live.example.com/careers');
    env.pages.html('https://live.example.com/careers', careersHtml(['Developer']));
    await env.watcher().run('manual');
    expect(env.watch.robots.get('gone.example.com')).toBeNull();
  });
});
