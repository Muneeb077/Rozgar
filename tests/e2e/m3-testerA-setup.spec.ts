/**
 * Tester A (M3 round 1): the first-run setup as the user meets it, on top of the M3-5 flow spec.
 *
 * - The user checklist says "Quit halfway once and start again: the setup opens at the step you
 *   left": a real quit (the app closes) and a new start, not only a renderer reload.
 * - Skipping every step and running the first search: what the user is told.
 * - The setup's "do it on its full screen" links: can the user get back to the setup?
 *
 * Isolation: see `m3-testerA-harness.ts` (net guard, mock keychain, seams, every OS prompt stubbed).
 */
import { expect, test } from './net-guard';
import { nav, startHarness, type Harness } from './m3-testerA-harness';
import { SETUP_STORAGE_KEY } from './first-run';

test.describe.configure({ mode: 'serial' });

let h: Harness;
test.beforeAll(async () => {
  test.setTimeout(180_000);
  h = await startHarness('testerA-setup');
});
test.afterAll(async () => h?.close());

const pane = () => h.page.getByTestId('setup-pane');

test('quit halfway and start again: the setup opens at the step the user left (USER-CHECKLIST §1)', async () => {
  test.setTimeout(120_000);
  const { page } = h;
  await expect(page.getByRole('heading', { level: 2, name: 'Set up Rozgar' })).toBeVisible();
  await pane().getByRole('button', { name: 'Import master resume…' }).click();
  await expect(page.getByTestId('setup-step-resume')).toHaveAttribute('data-state', 'done');
  await page.getByTestId('setup-next').click();
  await expect(page.getByTestId('step-profile')).toBeVisible();
  await page.getByTestId('setup-next').click(); // skip the details
  await expect(page.getByTestId('step-ai')).toBeVisible();

  // A real quit: the app process ends; then a new start with the same data folder.
  await h.app.close();
  await h.launch();
  await expect(h.page.getByRole('heading', { level: 2, name: 'Set up Rozgar' })).toBeVisible({ timeout: 30_000 });
  await expect(h.page.getByTestId('step-ai')).toBeVisible();
  await expect(h.page.getByTestId('setup-step-resume')).toHaveAttribute('data-state', 'done');
  await expect(h.page.getByTestId('setup-step-profile')).toHaveAttribute('data-state', 'skipped');
});

test('B3-A04: a scheduled catch-up search runs at the second start while the setup is still open (before "Find your first jobs")', async () => {
  test.fail(true, 'B3-A04: the scheduler catch-up runs at start-up regardless of the unfinished setup (default schedule 09:00/17:00)');
  test.setTimeout(60_000);
  const { page } = h;
  await expect(page.getByTestId('step-ai')).toBeVisible();
  // Give a start-up run time to show up.
  await page.waitForTimeout(3_000);
  expect(await page.evaluate(() => window.rozgar.discovery.history({ limit: 5 }))).toEqual([]);
});

test('B3-A01: after the first search with nothing set up, the queue says why it is empty (no AI → nothing scored)', async () => {
  test.setTimeout(150_000);
  const { page } = h;
  // Skip the rest (defaults: Claude for every task, no key).
  for (const step of ['ai', 'tracker', 'extras']) {
    await expect(page.getByTestId(`step-${step}`)).toBeVisible();
    await page.getByTestId('setup-next').click();
  }
  await expect(page.getByTestId('step-discovery')).toBeVisible();
  // A start-up catch-up search may already have run (then the button says "Search again").
  await expect.poll(async () => (await page.evaluate(() => window.rozgar.discovery.status())).state, { timeout: 90_000 }).toBe('idle');
  await pane().getByRole('button', { name: /^(Find jobs now|Search again)$/ }).click();
  await expect(page.getByTestId('discovery-done')).toBeVisible({ timeout: 90_000 });
  await expect.poll(async () => (await page.evaluate(() => window.rozgar.discovery.status())).state, { timeout: 90_000 }).toBe('idle');
  const last = (await page.evaluate(() => window.rozgar.discovery.history({ limit: 1 })))[0]!;
  const found = (await page.evaluate(() => window.rozgar.jobs.list({ reviewStates: ['new'], limit: 100 }))).items;
  expect(found.length).toBeGreaterThan(0);
  expect(found.every((i) => i.match === null)).toBe(true);
  expect(last.errors.map((e) => e.component)).toContain('scoring');
  await page.getByTestId('setup-finish').click();
  await expect(page.getByRole('heading', { level: 2, name: 'Review queue' })).toBeVisible();
  const queue = page.getByTestId('review-screen');
  await expect(queue).toContainText('Nothing to review right now.');
  // Found postings exist (under "More matches (not queued)"), unscored because no AI is set up:
  // the empty queue should say so and point to Settings, AI.
  await expect(queue).toContainText(/not scored|could not be scored|scoring failed/i, { timeout: 5_000 });
});

test('B3-A02: the setup counts every discovery error as a "source" ("8 sources had a problem": 7 company boards of 2 sources + the scoring step)', async () => {
  const { page } = h;
  // Back to the setup: it is still the start-up screen until finished; reopen it by clearing "finished".
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ current: 'discovery', skipped: [], completed: [], finished: false })), SETUP_STORAGE_KEY);
  await page.reload();
  await expect(page.getByTestId('step-discovery')).toBeVisible();
  const last = (await page.evaluate(() => window.rozgar.discovery.history({ limit: 1 })))[0]!;
  // Only job sources count as "sources" (scoring, tracker sync… are not sources).
  const sourceIds = new Set(last.perSource.map((p) => p.source as string));
  const sourcesWithErrors = new Set(last.errors.map((e) => e.component).filter((c) => sourceIds.has(c))).size;
  expect(last.errors.length).toBeGreaterThan(sourcesWithErrors);
  const done = page.getByTestId('discovery-done');
  const text = await done.innerText();
  const shown = Number(/(\d+) sources? had a problem/.exec(text)?.[1] ?? 0);
  expect(shown, text).toBe(sourcesWithErrors);
});

test('B3-A03: a setup link to a full screen (e.g. "Content") leaves no way back to the setup until the next start', async () => {
  const { page } = h;
  await expect(page.getByTestId('step-discovery')).toBeVisible();
  await page.getByTestId('setup-step-resume').getByRole('button').click();
  await pane().getByRole('button', { name: 'Content', exact: true }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Content' })).toBeVisible();
  // The user did what the setup sent them to do; now they want to continue the setup.
  const back = page.getByRole('button', { name: /setup/i }).or(page.getByRole('link', { name: /setup/i }));
  await expect(back.first()).toBeVisible({ timeout: 3_000 });
});

test('"Leave setup for now" goes to the review queue; the next start opens the setup again', async () => {
  test.setTimeout(90_000);
  const { page } = h;
  await page.reload();
  await expect(page.getByRole('heading', { level: 2, name: 'Set up Rozgar' })).toBeVisible();
  await page.getByRole('button', { name: 'Leave setup for now' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Review queue' })).toBeVisible();
  await nav(page, 'Applications').click();
  await page.reload();
  await expect(page.getByRole('heading', { level: 2, name: 'Set up Rozgar' })).toBeVisible();
  expect(h.consoleErrors.filter((e) => !/Download the React DevTools/.test(e))).toEqual([]);
});

test('B3-A09: the setup asks "What you want in your next job", but the text is pasted word for word into every cover letter', async () => {
  const { page } = h;
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ current: 'profile', skipped: [], completed: [], finished: false })), SETUP_STORAGE_KEY);
  await page.reload();
  const step = page.getByTestId('step-profile');
  await expect(step).toBeVisible();
  const field = step.getByRole('textbox', { name: /next job|motivation/i });
  await expect(field).toBeVisible();
  // The label or its hint must say plainly that the text goes into every cover letter as written.
  const described = await field.evaluate((el) => {
    const ids = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    const label = (el as HTMLTextAreaElement).labels?.[0]?.textContent ?? '';
    return `${label} ${ids.map((id) => document.getElementById(id)?.textContent ?? '').join(' ')}`;
  });
  expect(described).toMatch(/every cover letter|each cover letter|all cover letters/i);
  expect(described).not.toMatch(/what you want in your next job/i);
});
