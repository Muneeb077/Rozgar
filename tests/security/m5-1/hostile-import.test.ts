/**
 * M5-1 security: hostile spreadsheets (dangerous links, formulas, oversized files, too many sheets, a
 * renamed binary), the IPC surface of the import (no path in, no path out, forged tokens), and the
 * logs (base name only). Everything is synthetic.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initCore, type Core } from '../../../src/main/db/bootstrap';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { createDiscoveryRepos, createWatchlistRepos } from '../../../src/main/repos';
import { registerWatchlistHandlers } from '../../../src/main/watchlist/handlers';
import { createWatchlistImporter, IMPORT_MAX_FILE_BYTES, type WatchlistImporter } from '../../../src/main/watchlist/import';
import { createWatchlistService } from '../../../src/main/watchlist/service';
import { ImportPickResultSchema, type ImportPreview } from '../../../src/shared/contracts';
import { fakeKeyWrapper, MIGRATIONS_FOLDER, tempDir } from '../../helpers/security-core';
import { HEADER, inProcessHost, row, workbook } from '../../unit/m5-1/helpers';

let tmp: { dir: string; cleanup(): void };
let core: Core;
let importer: WatchlistImporter;
let handlers: IpcHandlers;
let picked: string | null;
const logged: unknown[] = [];
const event = { sender: null } as unknown as IpcSenderEvent;
const log = {
  info: (...a: unknown[]) => logged.push(a),
  warn: (...a: unknown[]) => logged.push(a),
  error: (...a: unknown[]) => logged.push(a),
  debug: (...a: unknown[]) => logged.push(a),
  child: () => log,
};

beforeEach(async () => {
  logged.length = 0;
  tmp = tempDir('rozgar-m5-1-sec-');
  core = await initCore({ userData: join(tmp.dir, 'userData'), keyWrapper: fakeKeyWrapper(), migrationsFolder: MIGRATIONS_FOLDER, version: '0.0.0-test' });
  const repos = createDiscoveryRepos(core.db.orm);
  const watch = createWatchlistRepos(core.db.orm);
  importer = createWatchlistImporter({ orm: core.db.orm, companies: repos.companies, imports: watch.imports, excelHost: inProcessHost(), log: log as never });
  handlers = {};
  registerWatchlistHandlers(handlers, {
    importer,
    service: createWatchlistService({ orm: core.db.orm, companies: repos.companies, repos: watch }),
    pickFile: () => Promise.resolve(picked),
    log: log as never,
  });
});
afterEach(() => {
  core.close();
  tmp.cleanup();
});

const dispatch = (channel: string, input?: unknown) => createIpcRouter({ handlers, isTrustedSender: () => true, onInternalError: () => undefined }).dispatch(channel, event, input);

async function pickFile(name: string, data: Uint8Array | string): Promise<Awaited<ReturnType<typeof dispatch>>> {
  const path = join(tmp.dir, 'Secret Folder', name);
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(tmp.dir, 'Secret Folder'), { recursive: true });
  writeFileSync(path, data);
  picked = path;
  return dispatch('watchlist.importPick');
}

describe('hostile links are never watched', () => {
  it('dangerous schemes, internal hosts, IPs and credentials go to review, never board/page', async () => {
    const bad = [
      'javascript:alert(document.cookie)',
      'file:///etc/passwd',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'https://127.0.0.1/careers',
      'https://169.254.169.254/latest/meta-data/',
      'https://10.0.0.5/jobs',
      'https://[::1]/jobs',
      'https://localhost:8080/careers',
      'https://router.local/careers',
      'https://user:secret@careers.example.com/',
      'https://0x7f000001/careers',
      'https://2130706433/careers',
      '\\\\server\\share\\careers.html',
    ];
    const data = await workbook({ All: [HEADER, ...bad.map((u, i) => row(`Hostile ${i}`, 'ON', u)), row('Hostile link cell', 'ON', { text: 'Careers', hyperlink: 'javascript:alert(1)' })] });
    const r = await pickFile('hostile.xlsx', data);
    expect(r.ok).toBe(true);
    const p = ImportPickResultSchema.parse(r.ok ? r.data : null) as ImportPreview;
    expect(Object.values(p.counts.board).reduce((a, b) => a + b, 0)).toBe(0);
    expect(p.counts.page).toBe(0);
    expect(p.counts.needsReview).toBe(bad.length + 1);
    expect(new Set(p.reviewRows.map((x) => x.reason))).toEqual(new Set(['no_link']));
    // Ticking them anyway stores no URL at all (nothing to fetch or open).
    const commit = await dispatch('watchlist.importCommit', { token: p.token, includeRowIds: p.reviewRows.map((x) => x.rowId), includeOff: false });
    expect(commit.ok).toBe(true);
    const { company } = await import('../../../src/main/db/schema');
    const urls = core.db.orm.select({ c: company.careersUrl }).from(company).all();
    expect(urls.every((u) => u.c === null)).toBe(true);
  });

  it('formula text is data: =HYPERLINK / DDE strings are kept as text, never evaluated', async () => {
    const text = 'Company Name,Careers / Job Board Link\n"=HYPERLINK(""https://evil.example"",""x"")",=cmd|\' /C calc\'!A0\n@SUM(1+1),+https://plus.example/careers\n';
    const r = await pickFile('formulas.csv', text);
    const p = ImportPickResultSchema.parse(r.ok ? r.data : null) as ImportPreview;
    expect(p.reviewRows.map((x) => x.name)).toEqual(['=HYPERLINK("https://evil.example","x")', '@SUM(1+1)']);
    expect(p.reviewRows.every((x) => x.reason === 'no_link')).toBe(true);
  });
});

describe('hostile files', () => {
  it('a renamed binary, a too-big file, a wrong extension and too many sheets are refused with a message', async () => {
    const renamed = await pickFile('renamed.xlsx', 'Company,Careers\nA,https://a.example\n');
    expect(renamed).toMatchObject({ ok: false, error: { code: 'FAILED' } });

    const big = await pickFile('big.csv', Buffer.alloc(IMPORT_MAX_FILE_BYTES + 1, 0x41));
    expect(big).toMatchObject({ ok: false, error: { code: 'FAILED', message: expect.stringMatching(/25 MB/) as unknown } });

    const exe = await pickFile('tool.exe', 'MZ');
    expect(exe).toMatchObject({ ok: false, error: { code: 'FAILED' } });

    const sheets: Record<string, (string | null)[][]> = {};
    for (let i = 0; i < 31; i++) sheets[`S${i}`] = [['Company', 'Careers']];
    const many = await pickFile('many.xlsx', await workbook(sheets));
    expect(many).toMatchObject({ ok: false, error: { code: 'FAILED', message: expect.stringMatching(/too big/) as unknown } });

    for (const r of [renamed, big, exe, many]) expect(JSON.stringify(r)).not.toContain('Secret Folder');
  });

  it('a directory or a missing file is refused', async () => {
    picked = tmp.dir + '.xlsx';
    expect(await dispatch('watchlist.importPick')).toMatchObject({ ok: false, error: { code: 'FAILED' } });
  });
});

describe('IPC surface', () => {
  it('importPick takes no input (never a path from the renderer)', async () => {
    const r = await dispatch('watchlist.importPick', { path: '/etc/passwd' });
    expect(r).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
  });

  it('commit needs the live token; forged or malformed tokens and unknown row ids do nothing', async () => {
    const data = await workbook({ All: [HEADER, row('Real Co', 'ON', 'https://real.example/careers'), row('Junk Co', 'ON', 'https://junk.example/contact')] });
    const r = await pickFile('ok.xlsx', data);
    const p = ImportPickResultSchema.parse(r.ok ? r.data : null) as ImportPreview;
    expect(await dispatch('watchlist.importCommit', { token: 'A'.repeat(32), includeRowIds: [], includeOff: false })).toMatchObject({ ok: false, error: { code: 'FAILED' } });
    expect(await dispatch('watchlist.importCommit', { token: '../../etc', includeRowIds: [], includeOff: false })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    expect(await dispatch('watchlist.importCommit', { token: p.token, includeRowIds: [], includeOff: false, rows: [{ name: 'Injected' }] })).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    const ok = await dispatch('watchlist.importCommit', { token: p.token, includeRowIds: [9_999_999, 12345], includeOff: false });
    expect(ok).toMatchObject({ ok: true, data: { added: 1, skipped: 1 } });
  });

  it('the preview and the logs carry the base name only', async () => {
    const data = await workbook({ All: [HEADER, row('Real Co', 'ON', 'https://real.example/careers')] });
    const r = await pickFile('Private Companies.xlsx', data);
    expect(r.ok && (r.data as ImportPreview).fileName).toBe('Private Companies.xlsx');
    expect(JSON.stringify(r)).not.toContain('Secret Folder');
    await pickFile('broken.xlsx', 'not a zip');
    const text = JSON.stringify(logged);
    expect(text).not.toContain('Secret Folder');
    expect(text).not.toContain(tmp.dir);
    expect(text).not.toContain('Real Co');
    expect(text).not.toContain('real.example');
  });
});
