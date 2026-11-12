/**
 * `data.wipe` in the real (unpackaged) app (TesterB note 4, B1-B04): main shows its own native
 * confirmation, modal to the requesting window, listing what will be deleted. Cancel deletes nothing;
 * confirm deletes the profile and restarts (the restart is replaced in main so no orphan app runs).
 * Uses Chromium's mock keychain; the real keychain item is never touched by unpackaged runs.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { MOCK_KEYCHAIN } from './launch-args';

const appRoot = join(import.meta.dirname, '..', '..');

let userDataDir: string;
let app: ElectronApplication;
let page: Page;

test.beforeEach(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-wipe-'));
  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  app = await electron.launch({ args: [appRoot, `--user-data-dir=${userDataDir}`, MOCK_KEYCHAIN], cwd: appRoot, env });
  page = await app.firstWindow();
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
  const CHROMIUM_EXIT =
    /^(Singleton(Lock|Cookie|Socket)|Local State|Preferences|Network Persistent State|Shared Dictionary|SharedStorage.*|Cache|Code Cache|GPUCache|DawnGraphiteCache|DawnWebGPUCache)$/;
  expect(readdirSync(userDataDir).filter((n) => !CHROMIUM_EXIT.test(n))).toEqual([]);
  const files = readdirSync(userDataDir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile());
  for (const f of files) expect(readFileSync(join(f.parentPath, f.name)).includes('ghp_eeee'), f.name).toBe(false);
});
