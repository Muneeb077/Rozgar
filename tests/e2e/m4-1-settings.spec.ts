/**
 * M4-1 through the real (unpackaged) app: Settings shows
 *   - Keys: "Last used …" for a saved key (B3-05) — the use is recorded by main; this spec writes the
 *     last-used file between two launches, since a real key use would need the network;
 *   - Tracker: "Last synced …" after a sync read Tracker.xlsx (B3-06);
 *   - Data: the artifact retention days (default 90), validated 7–3650, saved and kept after a restart.
 *
 * Nothing leaves the machine (net guard). Touch ID and the folder dialog are stubbed in main;
 * `--use-mock-keychain` keeps the login keychain untouched. Synthetic key values only.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { electron, expect, test, type ElectronApplication, type Page } from './net-guard';
import { skipFirstRunSetup } from './first-run';
import { MOCK_KEYCHAIN } from './launch-args';

test.describe.configure({ mode: 'serial' });

const appRoot = join(import.meta.dirname, '..', '..');
const KEY = 'e2e-CANARY-jooble-m4-1-0000';

let dir: string;
let userData: string;
let tracker: string;
let app: ElectronApplication;
let page: Page;

async function launch(): Promise<void> {
  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  delete env['ROZGAR_E2E_SEAMS'];
  app = await electron.launch({ args: [appRoot, `--user-data-dir=${userData}`, MOCK_KEYCHAIN], cwd: appRoot, env });
  page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await app.evaluate(({ dialog, systemPreferences }, folder) => {
    const sp = systemPreferences as unknown as Record<string, unknown>;
    sp['canPromptTouchID'] = () => true;
    sp['promptTouchID'] = () => Promise.resolve();
    dialog.showOpenDialog = (() => Promise.resolve({ canceled: false, filePaths: [folder] }));
  }, tracker);
  await skipFirstRunSetup(page);
}

async function openSettings(section: 'Keys' | 'Tracker' | 'Data'): Promise<void> {
  // Leave Settings first so it loads `settings.get` again.
  await page.keyboard.press('ControlOrMeta+1');
  await page.keyboard.press('ControlOrMeta+5');
  await expect(page.getByRole('heading', { level: 2, name: 'Settings' })).toBeVisible();
  const names = { Keys: /^Keys & connections/, Tracker: /^Tracker/, Data: /^Your data/ } as const;
  await page.getByRole('tab', { name: names[section] }).click();
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  dir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-m4-1-'));
  userData = join(dir, 'userData');
  tracker = join(dir, 'tracker');
  mkdirSync(tracker);
  await launch();
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
});

test('Data: retention days default to 90, out-of-range values are refused, a saved value stays', async () => {
  await openSettings('Data');
  const field = page.getByRole('spinbutton', { name: 'Keep generated files for' });
  await expect(field).toHaveValue('90');
  const group = page.getByTestId('retention');
  await field.fill('3');
  await expect(group).toContainText('Enter a whole number from 7 to 3650.');
  await expect(group.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await field.fill('45');
  await group.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Generated files are kept for 45 days.')).toBeVisible();
  expect((await page.evaluate(() => window.rozgar.settings.get())).settings.data).toEqual({ artifactRetentionDays: 45 });
});

test('Tracker: "Last synced" appears after a sync read Tracker.xlsx', async () => {
  await openSettings('Tracker');
  await expect(page.getByTestId('tracker-last-synced')).toHaveText('—');
  await page.getByRole('button', { name: 'Choose folder…' }).click();
  await expect(page.getByTestId('tracker-folder')).toHaveText(tracker);
  await expect
    .poll(async () => (await page.evaluate(() => window.rozgar.settings.get())).status.tracker.lastSyncedAt, { timeout: 30_000 })
    .not.toBeNull();
  // The panel reads it when Settings opens.
  await openSettings('Tracker');
  await expect(page.getByTestId('tracker-last-synced')).toHaveText(/\d/);
});

test('Keys: "Not used yet" for a new key, "Last used …" once main recorded a use; the value never shows', async () => {
  await page.evaluate((v) => window.rozgar.secrets.set({ name: 'jooble_api_key', value: v }), KEY);
  await openSettings('Keys');
  await expect(page.getByTestId('key-last-used-jooble')).toHaveText('Not used yet');
  expect((await page.evaluate(() => window.rozgar.settings.get())).status.secretsLastUsed.jooble_api_key).toBeNull();

  // A real use would reach Jooble; record one the way main does (timestamps only), then restart.
  await app.close();
  writeFileSync(join(userData, 'secrets-last-used.json'), JSON.stringify({ version: 1, lastUsed: { jooble_api_key: '2026-11-17T12:00:00.000Z' } }), { mode: 0o600 });
  await launch();
  const view = await page.evaluate(() => window.rozgar.settings.get());
  expect(view.status.secretsLastUsed.jooble_api_key).toBe('2026-11-17T12:00:00.000Z');
  expect(view.settings.data.artifactRetentionDays).toBe(45);
  expect(JSON.stringify(view)).not.toContain(KEY);
  await openSettings('Keys');
  await expect(page.getByTestId('key-last-used-jooble')).toHaveText(/^Last used /);
  expect(await page.content()).not.toContain(KEY);
  await openSettings('Data');
  await expect(page.getByRole('spinbutton', { name: 'Keep generated files for' })).toHaveValue('45');
});
