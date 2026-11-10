/**
 * Checks that only make sense against a *packaged* app (app.isPackaged === true). Opt-in: set
 * ROZGAR_PACKAGED_EXE to the packaged executable, e.g. after
 *   npx electron-builder --mac dir --arm64 -c.directories.output=/tmp/rozgar-pkg
 *   ROZGAR_PACKAGED_EXE=/tmp/rozgar-pkg/mac-arm64/Rozgar.app/Contents/MacOS/Rozgar npx playwright test packaged
 * Skipped otherwise, so `npm run test:e2e` stays green. Tester B, M0.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

const exe = process.env['ROZGAR_PACKAGED_EXE'] ?? '';

test.describe('packaged app', () => {
  test.skip(!exe, 'set ROZGAR_PACKAGED_EXE to run');
  let app: ElectronApplication;
  let page: Page;
  let userDataDir: string;

  test.beforeAll(async () => {
    userDataDir = mkdtempSync(join(tmpdir(), 'rozgar-pkg-'));
    // A hostile environment: the dev-server variable must be ignored once packaged.
    const env = {
      ...process.env,
      ELECTRON_RENDERER_URL: 'http://127.0.0.1:9/',
      NODE_ENV: 'development',
    } as Record<string, string>;
    app = await electron.launch({ executablePath: exe, args: [`--user-data-dir=${userDataDir}`], env });
    page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
  });
  test.afterAll(async () => {
    await app?.close();
    if (userDataDir) rmSync(userDataDir, { recursive: true, force: true });
  });

  test('is packaged, loads app.asar, ignores ELECTRON_RENDERER_URL', async () => {
    expect(await app.evaluate(({ app: a }) => a.isPackaged)).toBe(true);
    expect(page.url()).toBe('app://rozgar/index.html');
    // The scheme is served from inside the asar.
    const main = await app.evaluate(({ app: a }) => a.getAppPath());
    expect(main).toMatch(/app\.asar$/);
    expect(await page.evaluate(() => window.rozgar.app.ping())).toBe('pong');
    const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
    expect(csp).not.toMatch(/127\.0\.0\.1|localhost|unsafe/);
  });

  // B0-B02 (fixed): DevTools used to be enabled in the packaged build (webPreferences.devTools unset
  // and the default menu with View > Toggle Developer Tools kept).
  test('B0-B02: DevTools are unavailable in production', async () => {
    const state = await app.evaluate(({ BrowserWindow, Menu }) => {
      const roles: string[] = [];
      const walk = (m: Electron.Menu | null): void =>
        m?.items.forEach((i) => {
          if (i.role) roles.push(i.role.toLowerCase());
          walk(i.submenu ?? null);
        });
      walk(Menu.getApplicationMenu());
      const wc = BrowserWindow.getAllWindows()[0]!.webContents;
      wc.openDevTools({ mode: 'detach' });
      return {
        menuHasDevTools: roles.includes('toggledevtools'),
        menuHasReload: roles.includes('reload') || roles.includes('forcereload'),
        menuHasEdit: roles.includes('copy') && roles.includes('paste'),
      };
    });
    await page.waitForTimeout(800);
    const opened = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.webContents.isDevToolsOpened(),
    );
    expect(state.menuHasDevTools).toBe(false);
    expect(state.menuHasReload).toBe(false);
    expect(state.menuHasEdit).toBe(true);
    expect(opened).toBe(false);
  });
});
