/**
 * `data.wipe` in the real (unpackaged) app (TesterB note 4, B1-B04): main shows its own native
 * confirmation, modal to the requesting window, listing what will be deleted. Cancel deletes nothing;
 * confirm deletes the profile and restarts (the restart is replaced in main so no orphan app runs).
 * Uses Chromium's mock keychain; the real keychain item is never touched by unpackaged runs.
 */
import type BetterSqlite3 from 'better-sqlite3-multiple-ciphers';
import { createRequire } from 'node:module';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { electron, expect, test, type ElectronApplication, type Page } from './net-guard';
import { MOCK_KEYCHAIN } from './launch-args';

const appRoot = join(import.meta.dirname, '..', '..');
// Required by path: Playwright applies the tsconfig `paths` entry, which maps the bare name to its .d.ts.
const Database = createRequire(import.meta.url)(join(appRoot, 'node_modules', 'better-sqlite3-multiple-ciphers')) as typeof BetterSqlite3;

let userDataDir: string;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-wipe-'));
  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  app = await electron.launch({ args: [appRoot, `--user-data-dir=${userDataDir}`, MOCK_KEYCHAIN], cwd: appRoot, env });
  page = await app.firstWindow();
  // M2-5 wired the re-auth gate: stub Touch ID in main so no real OS prompt ever appears (it passes).
  await app.evaluate(({ systemPreferences }) => {
    const sp = systemPreferences as unknown as Record<string, unknown>;
    sp['canPromptTouchID'] = () => true;
    sp['promptTouchID'] = () => Promise.resolve();
  });
  await page.waitForLoadState('domcontentloaded');
});
test.afterEach(async () => {
  await app.close().catch(() => undefined);
  rmSync(userDataDir, { recursive: true, force: true });
});

/** Replaces showMessageBox in main: records parent window id + text, answers `response`. */
async function fakeDialog(response: number): Promise<void> {
  await app.evaluate(({ dialog, BrowserWindow }, answer) => {
    const g = globalThis as Record<string, unknown>;
    g['__dialogs'] = [];
    dialog.showMessageBox = ((...args: unknown[]) => {
      const [first, second] = args;
      const parent = first instanceof BrowserWindow ? first.webContents.id : null;
      const opts = (parent === null ? first : second) as { message?: string; detail?: string };
      (g['__dialogs'] as unknown[]).push({ parent, text: `${opts.message ?? ''}\n${opts.detail ?? ''}` });
      return Promise.resolve({ response: answer, checkboxChecked: false });
    });
  }, response);
}

const dialogs = () =>
  app.evaluate(() => (globalThis as Record<string, unknown>)['__dialogs'] as { parent: number | null; text: string }[]);
const windowId = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.id);

test('cancel in main’s confirmation deletes nothing, even with the renderer’s literal WIPE', async () => {
  await fakeDialog(1);
  const r = await page.evaluate(async () => {
    try {
      await window.rozgar.data.wipe({ confirm: 'WIPE' });
      return 'resolved';
    } catch (e) {
      return (e as Error).message;
    }
  });
  expect(r).toContain('RozgarIpcError:FAILED:Wipe cancelled');
  const shown = await dialogs();
  expect(shown).toHaveLength(1);
  expect(shown[0]!.parent).toBe(await windowId());
  expect(shown[0]!.text).toMatch(/database/i);
  expect(shown[0]!.text).toMatch(/API keys/i);
  expect(existsSync(join(userDataDir, 'data', 'rozgar.db'))).toBe(true);
  expect(existsSync(join(userDataDir, 'db.key.enc'))).toBe(true);
  // The app still works.
  expect(await page.evaluate(() => window.rozgar.app.ping())).toBe('pong');
});

test('confirm wipes the profile, Chromium data included, then restarts', async () => {
  await fakeDialog(0);
  await app.evaluate(({ app: electronApp }) => {
    const g = globalThis as Record<string, unknown>;
    g['__relaunched'] = false;
    electronApp.relaunch = () => {
      g['__relaunched'] = true;
    };
  });
  await page.evaluate((v) => window.rozgar.secrets.set({ name: 'github_token', value: v }), 'ghp_' + 'e'.repeat(36));
  const exited = new Promise<void>((resolve) => app.process().once('exit', () => resolve()));
  void page.evaluate(() => window.rozgar.data.wipe({ confirm: 'WIPE' })).catch(() => undefined);
  await exited;
  for (const p of ['data', 'db.key.enc', 'field.key.enc', 'secrets.enc.json', 'logs', 'Local Storage', 'Session Storage']) {
    expect(existsSync(join(userDataDir, p)), p).toBe(false);
  }
  // Only Chromium's lock files and what it re-creates while exiting may remain; no Rozgar data.
  // B1-08: `DIPS` (+ `-wal` / `-journal`) is Chromium's bounce-tracking-mitigation database. Its
  // storage is opened on a background sequence while the first window loads; on a loaded machine
  // the wipe can delete the half-initialized file, and Chromium then re-creates it empty before
  // exiting (reproduced under CPU load; a fresh profile creates the same file at every start). It
  // records only http(s) sites (Rozgar's window never leaves app://rozgar), so it is checked below.
  const CHROMIUM_EXIT =
    /^(Singleton(Lock|Cookie|Socket)|Local State|Preferences|Network Persistent State|Shared Dictionary|SharedStorage.*|Cache|Code Cache|GPUCache|DawnGraphiteCache|DawnWebGPUCache|DIPS(-wal|-journal)?)$/;
  expect(readdirSync(userDataDir).filter((n) => !CHROMIUM_EXIT.test(n))).toEqual([]);
  const files = readdirSync(userDataDir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile());
  for (const f of files) expect(readFileSync(join(f.parentPath, f.name)).includes('ghp_eeee'), f.name).toBe(false);
  expect(dipsSites(userDataDir)).toEqual([]);
});

/** Sites recorded in a re-created `DIPS` database (read from a copy; none when it is absent). */
function dipsSites(dir: string): string[] {
  if (!existsSync(join(dir, 'DIPS'))) return [];  const copy = mkdtempSync(join(tmpdir(), 'rozgar-e2e-dips-'));
  try {
    for (const n of ['DIPS', 'DIPS-wal', 'DIPS-journal']) if (existsSync(join(dir, n))) copyFileSync(join(dir, n), join(copy, n));
    const db = new Database(join(copy, 'DIPS'));
    try {
      const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name));
      const sites: string[] = [];
      if (tables.has('bounces')) sites.push(...(db.prepare('SELECT site FROM bounces').all() as { site: string }[]).map((r) => r.site));
      if (tables.has('popups')) sites.push(...(db.prepare('SELECT popup_site AS site FROM popups').all() as { site: string }[]).map((r) => r.site));
      return sites;
    } finally {
      db.close();
    }
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}
