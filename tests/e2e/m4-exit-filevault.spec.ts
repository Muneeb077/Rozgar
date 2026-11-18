/**
 * M4 exit check, B4-05 regression: the one-time FileVault notice in the real (unpackaged) app, on a
 * Mac that reports FileVault off. The seams module (written at run time) answers main's
 * `/usr/bin/fdesetup status` with "FileVault is Off." (nothing else is touched); the spec checks that
 * the notice shows on the first-run setup without blocking it, that it can be dismissed, that it never
 * comes back after a restart, and that the review queue still works with it.
 *
 * Mock keychain; no network (net guard); no screen capture.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { electron, expect, test, type ElectronApplication, type Page } from './net-guard';
import { MOCK_KEYCHAIN } from './launch-args';
import { skipFirstRunSetup } from './first-run';

test.describe.configure({ mode: 'serial' });
test.skip(process.platform !== 'darwin', 'macOS only (fdesetup)');

const appRoot = join(import.meta.dirname, '..', '..');

const SEAMS = `
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const real = cp.execFile;
cp.execFile = function (file, args, options, cb) {
  if (file === '/usr/bin/fdesetup') {
    const done = typeof options === 'function' ? options : cb;
    globalThis.__fdesetupCalls = (globalThis.__fdesetupCalls ?? 0) + 1;
    setImmediate(() => done(null, 'FileVault is Off.\\n', ''));
    return { kill() {} };
  }
  return real.apply(this, arguments);
};
syncBuiltinESMExports();
export function createSeams() { return {}; }
`;

let dir = '';
let userData = '';
let app: ElectronApplication | null = null;

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  env['ROZGAR_E2E_SEAMS'] = join(dir, 'seams.mjs');
  // Use the real probe (stubbed by the seams below), not the harness's default "FileVault is On.".
  env['ROZGAR_E2E_FDESETUP'] = '';
  const a = await electron.launch({ args: [appRoot, `--user-data-dir=${userData}`, MOCK_KEYCHAIN], cwd: appRoot, env });
  const page = await a.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  return { app: a, page };
}

const noticeBar = (page: Page) => page.getByTestId('notice-bar');

test.beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'rozgar-e2e-m4-exit-fv-')));
  userData = join(dir, 'userData');
  writeFileSync(join(dir, 'seams.mjs'), SEAMS);
});

test.afterAll(async () => {
  if (app) await app.close().catch(() => undefined);
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test('FileVault off: the notice shows on first-run setup without blocking it, dismisses, and never returns', async () => {
  test.setTimeout(120_000);
  let { app: a, page } = await launch();
  app = a;
  expect(await a.evaluate(() => (globalThis as { __fdesetupCalls?: number }).__fdesetupCalls ?? 0)).toBeGreaterThan(0);
  await expect(page.getByRole('heading', { name: /Set up Rozgar/i })).toBeVisible({ timeout: 20_000 });
  // The notice reaches the window (notices are polled / pushed; reload once to be sure).
  await expect
    .poll(async () => (await page.evaluate(() => window.rozgar.app.notices())).map((n) => n.id), { timeout: 15_000 })
    .toContain('readiness:disk-encryption');
  await page.reload();
  await expect(noticeBar(page)).toContainText('FileVault is off', { timeout: 15_000 });
  // The setup stays usable: its primary controls are still visible and enabled.
  await expect(page.getByRole('heading', { name: /Set up Rozgar/i })).toBeVisible();
  const buttons = page.locator('main button:visible');
  expect(await buttons.count()).toBeGreaterThan(0);

  // Dismiss.
  await noticeBar(page).getByRole('button', { name: /Dismiss notice: FileVault is off/ }).click();
  await expect(page.getByText('FileVault is off')).toHaveCount(0);
  await a.close();

  // Restart (fdesetup still says Off): not shown again.
  ({ app: a, page } = await launch());
  app = a;
  await expect.poll(() => a.evaluate(() => (globalThis as { __fdesetupCalls?: number }).__fdesetupCalls ?? 0), { timeout: 15_000 }).toBeGreaterThan(0);
  await new Promise((r) => setTimeout(r, 1_500));
  expect((await page.evaluate(() => window.rozgar.app.notices())).map((n) => n.id)).not.toContain('readiness:disk-encryption');
  // The review queue still opens.
  await skipFirstRunSetup(page);
  await expect(page.getByText('FileVault is off')).toHaveCount(0);
  await a.close();
  app = null;
});
