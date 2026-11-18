/**
 * Tester A (M3 round 1): Content, Profile, Settings and the notice bar as the user meets them, on
 * top of the M3-3 / M3-4 specs:
 *
 * - Content: a notes file imported through the native dialog → untrusted badge; edit / lock / unlock;
 *   a locked item survives a re-import of the master resume;
 * - Profile: every section saved and read back, link / salary validation, the motivation counter and
 *   its limit, the unsaved-changes guard ("Leave and discard");
 * - Settings: the re-auth cancel paths M3-4 does not cover (remove a key, Gmail disconnect, wipe at
 *   the OS prompt), export contents, tracker folder in a synced folder → notice bar → dismiss.
 *
 * Isolation: see `m3-testerA-harness.ts`. Export and the notes file live in the run's temp folder.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './net-guard';
import { FAKE_CLIENT } from '../helpers/fake-google';
import { finishSetup, mainGlobal, nav, seedThroughIpc, setMainGlobal, startHarness, type Harness } from './m3-testerA-harness';

test.describe.configure({ mode: 'serial' });

let h: Harness;
test.beforeAll(async () => {
  test.setTimeout(180_000);
  h = await startHarness('testerA-data');
  await finishSetup(h.page);
  await seedThroughIpc(h);
});
test.afterAll(async () => h?.close());

const toast = (text: string | RegExp) => h.page.locator('.toast').filter({ hasText: text }).first();

test('content: a notes file through the native dialog is added with an untrusted-source badge; edit, lock, re-import keeps the locked text', async () => {
  test.setTimeout(120_000);
  const { page } = h;
  const notes = join(h.dir, 'notes.md');
  writeFileSync(notes, '# Weekend Robot\n- Built a line-following robot with an Arduino and C.\n- Tuned the PID loop until it finished the track in 12 seconds.\n');
  await setMainGlobal(h.app, '__openPaths', [notes]);
  await nav(page, 'Content').click();
  await page.getByRole('button', { name: 'Import a text file…' }).click();
  await expect(page.getByTestId('ingest-result')).toContainText(/added/);
  const pool = page.getByTestId('content-pool');
  await page.getByRole('tab', { name: /Projects/ }).click();
  const robot = pool.locator('article.entry').filter({ hasText: 'Weekend Robot' });
  await expect(robot).toBeVisible();
  await expect(robot).toContainText(/text file|Text file|notes/i);
  await expect(robot).toContainText(/Untrusted|not checked|check/i);

  // Edit a master-resume bullet, then lock it.
  await page.getByRole('tab', { name: /Experience|Jobs/ }).click();
  const firstBullet = pool.locator('li.bullet').first();
  const bulletId = (await firstBullet.getAttribute('data-testid'))!.replace(/^bullet-/, '');
  await firstBullet.getByRole('button', { name: /^Edit/ }).click();
  const editor = page.getByTestId('item-editor');
  const field = editor.getByRole('textbox').first();
  await field.fill('Wrote the automated test suite for Beacon 3.0 (my own wording, tester A).');
  await editor.getByRole('button', { name: /^Save/ }).click();
  await expect(toast('Saved.')).toBeVisible();
  await page.getByTestId(`bullet-${bulletId}`).getByRole('button', { name: /^Lock/ }).click();
  await expect(toast(/^Locked/)).toBeVisible();

  // Re-import the master resume: the locked bullet keeps the user's text.
  await page.getByRole('button', { name: 'Import master resume again…' }).click();
  await expect(page.getByTestId('tex-result')).toBeVisible();
  const items = await page.evaluate(() => window.rozgar.content.list());
  const b = items.find((x) => x.id === bulletId);
  expect(b).toMatchObject({ text: 'Wrote the automated test suite for Beacon 3.0 (my own wording, tester A).', locked: true });
});

test('profile: every section saves and reads back; link and salary validation; the motivation counter stops at 1500', async () => {
  test.setTimeout(120_000);
  const { page } = h;
  await nav(page, 'Profile').click();
  const form = page.getByTestId('profile-form');
  await form.getByLabel('LinkedIn').fill('http://linkedin.com/in/jordan');
  await form.getByLabel('GitHub').fill('https://github.com/jordan-test');
  await form.getByLabel('Fill in a salary expectation when a form asks').check();
  await form.getByLabel('Minimum (CAD)').fill('90000');
  await form.getByLabel('Maximum (CAD)').fill('80000');
  await form.getByLabel('Notice period').fill('2 weeks');
  await form.getByLabel('Willing to relocate?').selectOption('yes');
  await form.getByLabel('Places you would move to').fill('Vancouver\nMontréal');
  await form.getByLabel('Veteran').selectOption({ index: 1 });
  await form.getByRole('button', { name: /Add a saved answer|Add saved answer|Add an answer/ }).click();
  await form.getByLabel('Question 1', { exact: true }).fill('Why do you want to work here?');
  await form.getByLabel('Answer 1', { exact: true }).fill('I like building tools people use every day.');

  const motivation = form.getByLabel('Cover letter motivation');
  await motivation.fill('a'.repeat(1600));
  expect((await motivation.inputValue()).length).toBe(1500);
  await expect(form).toContainText('1500 / 1500 characters');
  await motivation.fill('I want to build reliable software for Canadian teams.');
  await expect(form).toContainText(`${'I want to build reliable software for Canadian teams.'.length} / 1500 characters`);

  await form.getByRole('button', { name: /^Save/ }).click();
  await expect(form.getByText('The address must start with https://')).toBeVisible();
  await expect(form.getByText('The maximum must be at least the minimum.')).toBeVisible();
  await expect(form.getByLabel('LinkedIn')).toBeFocused();
  await form.getByLabel('LinkedIn').fill('https://www.linkedin.com/in/jordan');
  await form.getByLabel('Maximum (CAD)').fill('110000');
  await form.getByRole('button', { name: /^Save/ }).click();
  await expect(toast('Profile saved.')).toBeVisible();

  const p = await page.evaluate(() => window.rozgar.profile.get());
  expect(p.links.linkedin).toBe('https://www.linkedin.com/in/jordan');
  expect(p.salary).toMatchObject({ min: 90000, max: 110000 });
  expect(p.relocation).toMatchObject({ willing: true, locations: ['Vancouver', 'Montréal'] });
  expect(p.savedAnswers).toEqual([expect.objectContaining({ question: 'Why do you want to work here?' })]);
  expect(p.letterMotivation).toBe('I want to build reliable software for Canadian teams.');

  // Re-read through the screen.
  await nav(page, 'Review').click();
  await nav(page, 'Profile').click();
  await expect(page.getByTestId('profile-form').getByLabel('Notice period')).toHaveValue('2 weeks');
});

test('profile: unsaved changes ask before leaving; "Leave and discard changes" really discards', async () => {
  const { page } = h;
  const form = page.getByTestId('profile-form');
  await form.getByLabel('City').fill('Halifax');
  await nav(page, 'Settings').click();
  const dlg = page.getByRole('alertdialog', { name: 'Leave without saving?' }).or(page.getByRole('dialog', { name: 'Leave without saving?' }));
  await expect(dlg).toBeVisible();
  await dlg.getByRole('button', { name: 'Leave and discard changes' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Settings' })).toBeVisible();
  expect((await page.evaluate(() => window.rozgar.profile.get())).contact.city).toBe('Toronto');
});

test('settings: re-auth cancelled for Remove key and for wipe changes nothing and says why', async () => {
  test.setTimeout(120_000);
  const { page } = h;
  await nav(page, 'Settings').click();
  await page.getByRole('tab', { name: 'Keys & connections' }).click();
  await setMainGlobal(h.app, '__touchIdFail', true);
  const before = await mainGlobal<number>(h.app, '__touchId');

  await page.getByRole('button', { name: 'Remove Adzuna App key' }).click();
  const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog'));
  if (await confirm.count()) await confirm.getByRole('button', { name: /^Remove/ }).click();
  await expect(page.locator('.toast, [role="alert"]').filter({ hasText: /confirm|cancel|not removed|Touch ID|password/i }).first()).toBeVisible();
  expect((await page.evaluate(() => window.rozgar.settings.get())).status.secretsConfigured['adzuna_app_key']).toBe(true);
  expect(await mainGlobal<number>(h.app, '__touchId')).toBeGreaterThan(before);

  await page.getByRole('tab', { name: 'Your data' }).click();
  await page.getByLabel('Type WIPE to confirm').fill('WIPE');
  await page.getByRole('button', { name: 'Delete everything…' }).click();
  await expect(page.getByTestId('settings-data')).toContainText(/not deleted|Nothing was deleted|cancel/i);
  expect(await mainGlobal<number>(h.app, '__exits')).toBe(0);
  expect((await page.evaluate(() => window.rozgar.content.list())).length).toBeGreaterThan(0);
  await setMainGlobal(h.app, '__touchIdFail', false);
});

test('export: the zip holds profile, content and applications, and no key or token', async () => {
  test.setTimeout(90_000);
  const { page } = h;
  await page.getByRole('button', { name: 'Export…' }).click();
  await expect(page.getByTestId('settings-data')).toContainText(/Exported|saved/i, { timeout: 30_000 });
  const zip = readdirSync(h.dir).find((f) => f.endsWith('.zip'));
  expect(zip).toBeTruthy();
  const out = join(h.dir, 'export-unzipped');
  mkdirSync(out);
  execFileSync('unzip', ['-q', join(h.dir, zip!), '-d', out]);
  const files = readdirSync(out, { recursive: true }) as string[];
  const text = files.map((f) => join(out, f)).filter((f) => existsSync(f) && !/\.(pdf|xlsx)$/.test(f)).map((f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } }).join('\n');
  expect(text).toContain('Jordan');
  expect(text).toContain('Weekend Robot');
  expect(text).not.toContain('e2e-app-key-000');
  expect(text).not.toContain('e2e-app-id');
});

test('B3-A08: tracker folder inside a synced folder (Dropbox): the Tracker tab warns, but the notice bar only catches up a minute later', async () => {
  test.setTimeout(90_000);
  const { page } = h;
  const synced = join(h.dir, 'Dropbox', 'Jobs');
  mkdirSync(synced, { recursive: true });
  await setMainGlobal(h.app, '__openPaths', [synced]);
  await page.getByRole('tab', { name: 'Tracker' }).click();
  await page.getByTestId('settings-tracker').getByRole('button', { name: /Choose|Change/ }).click();
  await expect(page.getByTestId('settings-tracker')).toContainText(synced);
  await expect(page.getByTestId('settings-tracker')).toContainText(/Dropbox/);
  expect((await page.evaluate(() => window.rozgar.app.notices())).map((n) => n.kind)).toContain('tracker_cloud_folder');
  await expect(page.getByTestId('notice-bar').filter({ hasText: /Dropbox/ })).toBeVisible({ timeout: 5_000 });
});

test('the notice bar: shown on the next window focus; Dismiss removes it for good (also after a restart of the window)', async () => {
  test.setTimeout(60_000);
  const { page } = h;
  const bar = page.getByTestId('notice-bar');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(bar.filter({ hasText: /Dropbox/ })).toBeVisible({ timeout: 10_000 });
  await bar.getByRole('button', { name: /Dismiss/ }).first().click();
  await expect(bar.filter({ hasText: /Dropbox/ })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { level: 2 })).toBeVisible();
  await page.waitForTimeout(1_500);
  await expect(bar.filter({ hasText: /Dropbox/ })).toHaveCount(0);
});

test('Gmail: disconnect with the OS prompt cancelled keeps the connection and says so', async () => {
  test.setTimeout(90_000);
  const { page } = h;
  await nav(page, 'Settings').click();
  await page.getByRole('tab', { name: 'Keys & connections' }).click();
  const gmail = page.getByTestId('gmail-card');
  for (const [label, value] of [['Google OAuth client ID', FAKE_CLIENT.clientId], ['Google OAuth client secret', FAKE_CLIENT.clientSecret]] as const) {
    await gmail.getByRole('button', { name: `Add ${label}` }).click();
    await gmail.getByLabel(label, { exact: true }).fill(value);
    await gmail.getByLabel(label, { exact: true }).press('Enter');
    await expect(gmail.getByRole('button', { name: `Replace ${label}` })).toBeVisible();
  }
  await gmail.getByRole('button', { name: 'Connect Gmail' }).click();
  await expect(gmail.getByTestId('gmail-status')).toContainText('Connected', { timeout: 20_000 });

  await setMainGlobal(h.app, '__touchIdFail', true);
  await gmail.getByRole('button', { name: 'Disconnect Gmail' }).click();
  await page.getByRole('alertdialog', { name: 'Disconnect Gmail?' }).getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.locator('.toast, [role="alert"]').filter({ hasText: /confirm|cancel|Touch ID|password|not disconnected/i }).first()).toBeVisible();
  await expect(gmail.getByTestId('gmail-status')).toContainText('Connected');
  expect((await page.evaluate(() => window.rozgar.gmail.status())).connected).toBe(true);
  await setMainGlobal(h.app, '__touchIdFail', false);
  expect(await page.evaluate(() => document.documentElement.outerHTML)).not.toContain(FAKE_CLIENT.clientSecret);
});

test('no renderer errors during the run', () => {
  expect(h.consoleErrors.filter((e) => !/Download the React DevTools/.test(e))).toEqual([]);
});
