/**
 * M4 Tester A: app lifecycle and M4-1 wiring through the real app, through the net guard.
 *
 * Runs against the unpackaged build by default. With `ROZGAR_TEST_BUILD_EXE` (the test-only copy made
 * from the installed `.dmg` by `node scripts/release/make-test-build.mjs --keep`: the shipped
 * `app.asar` bytes, executable renamed so the net guard and Playwright are accepted) it runs the
 * same checks on the packaged code.
 *
 * - Retention at start-up (M4-1 §1): an old file of an application folder with no DB row is removed,
 *   a fresh one stays, a non-application folder and a symlink target outside are never touched.
 * - Retention setting through IPC: 7..3650 only, persists across a restart.
 * - Restart after SIGKILL (abnormal exit) on the same profile: the window opens, the DB reopens.
 * - SIGTERM while the window has unsaved edits: still exits 0 (no prompt), logged.
 *
 * Mock keychain; no network (net guard); no screen capture.
 */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { electron, expect, test, type ElectronApplication, type Page } from './net-guard';
import { MOCK_KEYCHAIN } from './launch-args';
import { skipFirstRunSetup } from './first-run';

test.describe.configure({ mode: 'serial' });

const appRoot = join(import.meta.dirname, '..', '..');
const exe = process.env['ROZGAR_TEST_BUILD_EXE'] ?? '';
const DAY = 86_400_000;

let dir = '';
let userData = '';

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  delete env['ROZGAR_E2E_SEAMS'];
  const app = exe
    ? await electron.launch({ executablePath: exe, args: [`--user-data-dir=${userData}`, MOCK_KEYCHAIN], cwd: dir, env })
    : await electron.launch({ args: [appRoot, `--user-data-dir=${userData}`, MOCK_KEYCHAIN], cwd: appRoot, env });
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  return { app, page };
}

function exited(app: ElectronApplication): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  const p = app.process();
  if (p.exitCode !== null || p.signalCode !== null) return Promise.resolve({ code: p.exitCode, signal: p.signalCode });
  return new Promise((resolve) => p.once('exit', (code, signal) => resolve({ code, signal })));
}

const readLog = () => {
  const f = join(userData, 'logs', 'rozgar.log');
  return existsSync(f) ? readFileSync(f, 'utf8') : '';
};

function oldFile(p: string, days: number): void {
  writeFileSync(p, '%PDF-1.7 tester A', { mode: 0o600 });
  const t = new Date(Date.now() - days * DAY);
  utimesSync(p, t, t);
}

test.beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'rozgar-e2e-m4-tA-')));
  userData = join(dir, 'userData');
});

test.afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test('first start creates the profile; the retention setting is validated and persists across a restart', async () => {
  let { app, page } = await launch();
  try {
    const before = (await page.evaluate(() => window.rozgar.settings.get())).settings.data.artifactRetentionDays;
    expect(before).toBe(90);
    for (const bad of [6, 3651, 12.5, -1, 0]) {
      const r = await page.evaluate((v) => window.rozgar.settings.set({ data: { artifactRetentionDays: v } }).then(() => 'ok', (e: Error) => `err:${e.message}`), bad);
      expect(r, `value ${bad}`).toMatch(/^err:/);
    }
    await page.evaluate(() => window.rozgar.settings.set({ data: { artifactRetentionDays: 30 } }));
  } finally {
    await app.close();
  }
  ({ app, page } = await launch());
  try {
    expect((await page.evaluate(() => window.rozgar.settings.get())).settings.data.artifactRetentionDays).toBe(30);
  } finally {
    await app.close();
  }
});

test('retention runs at start-up: old generated files go, fresh ones and everything else stay', async () => {
  const artifacts = join(userData, 'artifacts');
  const outside = join(dir, 'outside');
  mkdirSync(outside);
  oldFile(join(outside, 'keep-me.pdf'), 400);
  const rev = join(artifacts, '4242', 'r0000000000000000');
  mkdirSync(rev, { recursive: true, mode: 0o700 });
  oldFile(join(rev, 'resume.pdf'), 31); // > 30 days (setting from the previous test)
  oldFile(join(rev, 'resume.tex'), 31);
  oldFile(join(rev, 'fresh.pdf'), 29);
  symlinkSync(join(outside, 'keep-me.pdf'), join(rev, 'link.pdf'));
  const notApp = join(artifacts, 'notes');
  mkdirSync(notApp);
  oldFile(join(notApp, 'mine.pdf'), 400);

  const { app } = await launch();
  try {
    await expect.poll(() => existsSync(join(rev, 'resume.pdf')), { timeout: 15_000 }).toBe(false);
    expect(existsSync(join(rev, 'resume.tex'))).toBe(false);
    expect(existsSync(join(rev, 'fresh.pdf'))).toBe(true);
    expect(lstatSync(join(rev, 'link.pdf')).isSymbolicLink()).toBe(true);
    expect(existsSync(join(outside, 'keep-me.pdf'))).toBe(true);
    expect(existsSync(join(notApp, 'mine.pdf'))).toBe(true);
    expect(readLog()).toContain('old artifacts removed');
  } finally {
    await app.close();
  }
});

test('after a SIGKILL the next start on the same profile opens the window and the DB', async () => {
  const first = await launch();
  await skipFirstRunSetup(first.page);
  const done = exited(first.app);
  first.app.process().kill('SIGKILL');
  expect((await done).signal).toBe('SIGKILL');
  await first.app.close().catch(() => undefined);

  const t0 = Date.now();
  const { app, page } = await launch();
  try {
    expect(Date.now() - t0).toBeLessThan(25_000);
    const view = await page.evaluate(() => window.rozgar.settings.get());
    expect(view.settings.data.artifactRetentionDays).toBe(30);
    await expect(page.getByRole('heading', { level: 2 })).toBeVisible();
    expect(readLog()).not.toContain('could not start');
  } finally {
    await app.close();
  }
});

test('SIGTERM with an unsaved edit on screen: no prompt, logged, exit 0', async () => {
  const { app, page } = await launch();
  try {
    // The shortcut handler exists only once the shell has rendered (a press right after
    // domcontentloaded was lost: M4-F3 found this race on a full run).
    await expect(page.getByTestId('app-shell')).toBeVisible();
    await page.keyboard.press('ControlOrMeta+5');
    await expect(page.getByRole('heading', { level: 2, name: 'Settings' })).toBeVisible();
    await page.getByRole('tab', { name: /^Your data/ }).click();
    await page.getByRole('spinbutton', { name: 'Keep generated files for' }).fill('45');
    const done = exited(app);
    app.process().kill('SIGTERM');
    const res = await Promise.race([done, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 20_000))]);
    expect(res).toEqual({ code: 0, signal: null });
    expect(readLog()).toContain('"msg":"shutdown complete","signal":"SIGTERM"');
  } finally {
    await app.close().catch(() => undefined);
  }
});
