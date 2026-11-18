/**
 * M3 exit check (functional + security): fresh variants of the B3-A12 close guard (the review
 * screen's cover-letter edit, not Profile; a clean quit; a hung renderer) and the B3-A08 notice
 * refetch (a OneDrive folder, not Dropbox). 1024×700.
 *
 * Isolation: `m3-testerA-harness.ts` (net guard, mock keychain, seams, every OS prompt stubbed).
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './net-guard';
import { detectTexEngine } from '../../src/main/resume/compiler';
import { discover, finishSetup, mainGlobal, nav, prepareInUi, queued, seedThroughIpc, setMainGlobal, startHarness, HOOT_DEV, type Harness } from './m3-testerA-harness';

test.describe.configure({ mode: 'serial' });

let h: Harness;
let hasTex = false;
test.beforeAll(async () => {
  test.setTimeout(180_000);
  hasTex = (await detectTexEngine()) !== null;
  h = await startHarness('m3-exit');
  await finishSetup(h.page);
  await seedThroughIpc(h);
  await discover(h);
});
test.afterAll(async () => h?.close());

const windows = () => h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).length);
const messages = () => mainGlobal<string[]>(h.app, '__messages');
const exited = (ms: number) =>
  new Promise<boolean>((resolve) => {
    const proc = h.app.process();
    if (proc.exitCode !== null || proc.signalCode !== null) return resolve(true);
    const t = setTimeout(() => resolve(false), ms);
    proc.once('exit', () => {
      clearTimeout(t);
      resolve(true);
    });
  });

test('B3-A08 variant: a tracker folder inside OneDrive shows the notice bar at once', async () => {
  const { page } = h;
  const synced = join(h.dir, 'OneDrive - Personal', 'Jobs');
  mkdirSync(synced, { recursive: true });
  await setMainGlobal(h.app, '__openPaths', [synced]);
  await nav(page, 'Settings').click();
  await page.getByRole('tab', { name: 'Tracker' }).click();
  await page.getByTestId('settings-tracker').getByRole('button', { name: /Choose|Change/ }).click();
  await expect(page.getByTestId('notice-bar').filter({ hasText: /OneDrive/ })).toBeVisible({ timeout: 5_000 });
  // Back to a normal folder for the rest.
  await setMainGlobal(h.app, '__openPaths', [h.trackerDir]);
  await page.getByTestId('settings-tracker').getByRole('button', { name: /Choose|Change/ }).click();
  await expect(page.getByTestId('settings-tracker')).toContainText(h.trackerDir);
});

test('B3-A12 variant: an unsaved cover-letter edit survives a quit with "Stay"; the services keep working', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  test.setTimeout(180_000);
  const { page } = h;
  const job = (await queued(page)).find((i) => i.job.url === HOOT_DEV)?.job ?? (await queued(page))[0]!.job;
  await prepareInUi(page, job);
  await page.getByRole('tab', { name: /Cover letter/ }).click();
  await page.getByTestId('edit-letter').click();
  const editor = page.getByTestId('letter-editor');
  const box = (await editor.evaluate((e) => e.tagName)) === 'TEXTAREA' ? editor : editor.locator('textarea').first();
  await box.fill('Dear Hiring Manager,\n\nEXIT-CHECK unsaved edit.\n\nSincerely,\nJordan');
  await setMainGlobal(h.app, '__messageResponse', 1);
  const before = (await messages()).length;
  await h.app.evaluate(({ app }) => app.quit());
  await expect.poll(async () => (await messages()).slice(before)).toContain('Leave without saving?');
  await page.waitForTimeout(500);
  expect(await windows()).toBe(1);
  await expect(box).toHaveValue(/EXIT-CHECK unsaved edit/);
  expect((await page.evaluate(() => window.rozgar.profile.get())).contact).toBeDefined();
});

test('B3-A12 variant: "Leave" on quit discards only the unsaved text; stored data is intact after a restart', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  test.setTimeout(120_000);
  const before = (await h.page.evaluate(() => window.rozgar.applications.list())).map((a) => a.application.id);
  await setMainGlobal(h.app, '__messageResponse', 0);
  await h.app.evaluate(({ app }) => app.quit());
  expect(await exited(20_000)).toBe(true);
  await h.launch();
  await h.page.getByRole('heading', { level: 2 }).first().waitFor();
  const after = (await h.page.evaluate(() => window.rozgar.applications.list())).map((a) => a.application.id);
  expect(after).toEqual(before);
  const d = await h.page.evaluate((id) => window.rozgar.applications.get({ applicationId: id }), before[0]!);
  expect(JSON.stringify(d)).not.toContain('EXIT-CHECK');
});

test('B3-A12 variant: a quit with nothing unsaved asks nothing and exits', async () => {
  test.setTimeout(60_000);
  // Any prompt would be answered "Stay" and keep Rozgar running: exiting proves none was shown.
  await setMainGlobal(h.app, '__messageResponse', 1);
  await h.app.evaluate(({ app }) => app.quit());
  expect(await exited(20_000)).toBe(true);
  await h.launch();
  await h.page.getByRole('heading', { level: 2 }).first().waitFor();
});

test('B3-A12 variant: quit cannot hang on a hung renderer', async () => {
  test.setTimeout(60_000);
  const { page } = h;
  // Hang the renderer's main thread (never resolves; not awaited).
  void page.evaluate(() => {
    for (;;) {
      /* busy */
    }
  }).catch(() => undefined);
  await new Promise((r) => setTimeout(r, 500));
  await h.app.evaluate(({ app }) => app.quit()).catch(() => undefined);
  expect(await exited(25_000)).toBe(true);
});
