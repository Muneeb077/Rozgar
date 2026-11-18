/**
 * Fixer M3-F2, B3-A12: unsaved edits are not lost silently when the window closes or Rozgar quits.
 * The renderer blocks `beforeunload` while a screen has unsaved edits; main asks "Leave without
 * saving?" (native message box, stubbed here by the Tester A harness: `__messageResponse` 0 = leave,
 * 1 = stay). "Stay" keeps the window, the typing and the running services; "Leave" closes.
 *
 * Isolation: `m3-testerA-harness.ts` (net guard, mock keychain, every OS prompt stubbed).
 */
import { expect, test } from './net-guard';
import { finishSetup, mainGlobal, nav, setMainGlobal, startHarness, type Harness } from './m3-testerA-harness';

test.describe.configure({ mode: 'serial' });

let h: Harness;
test.beforeAll(async () => {
  test.setTimeout(120_000);
  h = await startHarness('f2-close');
  await finishSetup(h.page);
});
test.afterAll(async () => h?.close());

const windows = () => h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).length);
const messages = () => mainGlobal<string[]>(h.app, '__messages');

test('B3-A12: closing the window with an unsaved Profile edit asks; "Stay" keeps the window and the edit', async () => {
  const { page } = h;
  await nav(page, 'Profile').click();
  const city = page.getByLabel('City', { exact: true });
  await expect(city).toBeVisible();
  await city.fill('Halifax');
  await setMainGlobal(h.app, '__messageResponse', 1);
  const before = (await messages()).length;
  await h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  await expect.poll(async () => (await messages()).slice(before)).toContain('Leave without saving?');
  await page.waitForTimeout(500);
  expect(await windows()).toBe(1);
  await expect(city).toHaveValue('Halifax');
});

test('B3-A12: quitting with the edit asks first; "Stay" cancels the quit and Rozgar keeps working', async () => {
  const { page } = h;
  const before = (await messages()).length;
  await h.app.evaluate(({ app }) => app.quit());
  await expect.poll(async () => (await messages()).slice(before)).toContain('Leave without saving?');
  await page.waitForTimeout(500);
  expect(await windows()).toBe(1);
  // Services were not stopped: the database still answers.
  expect((await page.evaluate(() => window.rozgar.profile.get())).contact).toBeDefined();
  await expect(page.getByLabel('City', { exact: true })).toHaveValue('Halifax');
});

test('B3-A12: "Leave and discard changes" closes the window (asked once, no second prompt)', async () => {
  await setMainGlobal(h.app, '__messageResponse', 0);
  const before = (await messages()).length;
  await h.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  await expect.poll(windows, { timeout: 10_000 }).toBe(0);
  expect((await messages()).slice(before)).toEqual(['Leave without saving?']);
  expect(h.consoleErrors.filter((e) => !/Download the React DevTools/.test(e))).toEqual([]);
});
