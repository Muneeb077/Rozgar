/**
 * Fixer M3-F2: the screens changed for Tester A's round-1 findings, at 1024×700, light and dark:
 * axe (incl. contrast) has 0 violations, nothing scrolls sideways, and no CSP violation is reported.
 *
 * - setup "Your details" with the cover-letter paragraph and its preview (B3-A09);
 * - setup last step with run problems counted per source (B3-A02);
 * - the "Back to setup" bar (B3-A03) and the empty queue explaining unscored postings (B3-A01);
 * - the queue with two-line titles (B3-A05);
 * - the sign-off rail with many blank required questions (B3-A10, needs a TeX engine).
 *
 * Screenshots are written only when `ROZGAR_F2_SCREENS` names a folder.
 * Isolation: `m3-testerA-harness.ts` (net guard, mock keychain, seams, every OS prompt stubbed).
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, test } from './net-guard';
import { detectTexEngine } from '../../src/main/resume/compiler';
import { SETUP_STORAGE_KEY } from './first-run';
import { discover, GEOTAB, horizontalOverflow, nav, prepareInUi, queued, seedThroughIpc, setMainGlobal, startHarness, type Harness } from './m3-testerA-harness';

const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const SHOTS = process.env['ROZGAR_F2_SCREENS'];

test.describe.configure({ mode: 'serial' });

let h: Harness;
let hasTex = false;
const csp: string[] = [];

test.beforeAll(async () => {
  test.setTimeout(180_000);
  hasTex = (await detectTexEngine()) !== null;
  h = await startHarness('f2-screens');
  await h.page.exposeFunction('__reportCsp', (v: string) => csp.push(v)).catch(() => undefined);
  const install = () =>
    document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __reportCsp(v: string): void }).__reportCsp(`${e.violatedDirective} ${e.blockedURI}`));
  await h.page.addInitScript(install);
  await h.page.evaluate(install);
});
test.afterAll(async () => h?.close());

async function settle(): Promise<void> {
  await expect
    .poll(() =>
      h.page.evaluate(async () => {
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return document.getAnimations().filter((a) => a.playState === 'running').length;
      }),
    )
    .toBe(0);
}

/** axe (with contrast) and no sideways scroll, in light and dark; a screenshot each when asked. */
async function checkBothThemes(context: string, shot: string): Promise<void> {
  const { page } = h;
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(theme === 'dark');
    await settle();
    await page.evaluate(AXE_SOURCE);
    const violations = await page.evaluate(async () => {
      const a = (window as unknown as { axe: { run(c: Document, o: unknown): Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> } }).axe;
      const r = await a.run(document, { resultTypes: ['violations'] });
      return r.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).slice(0, 5).join(' | ')}`);
    });
    expect(violations, `axe violations on ${context} (${theme})`).toEqual([]);
    const overflow = await horizontalOverflow(page);
    expect(overflow.doc, `${context} (${theme}) scrolls sideways: ${overflow.offenders.join(', ')}`).toBeLessThanOrEqual(overflow.win);
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: join(SHOTS, `m3-f2-${shot}-${theme}.png`), animations: 'disabled' });
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

const setStep = (step: string) =>
  h.page.evaluate(([k, s]) => localStorage.setItem(k!, JSON.stringify({ current: s, skipped: [], completed: [], finished: false })), [SETUP_STORAGE_KEY, step]);

test('setup "Your details": the cover-letter paragraph with its preview (B3-A09)', async () => {
  const { page } = h;
  await setStep('profile');
  await page.reload();
  const field = page.getByRole('textbox', { name: /Cover-letter motivation paragraph/ });
  await expect(field).toBeVisible();
  await field.fill('I enjoy building tools that small teams rely on every day.');
  await expect(page.getByTestId('motivation-preview-text')).toHaveText('I enjoy building tools that small teams rely on every day.');
  await checkBothThemes('setup details', 'setup-details');
  await field.fill('');
});

test('setup last step after a search with no AI: problems per source, then the empty queue explains it (B3-A01, A02, A03)', async () => {
  test.setTimeout(150_000);
  const { page } = h;
  await setStep('discovery');
  await page.reload();
  await expect(page.getByTestId('step-discovery')).toBeVisible();
  await expect.poll(async () => (await page.evaluate(() => window.rozgar.discovery.status())).state, { timeout: 90_000 }).toBe('idle');
  await page.getByTestId('setup-pane').getByRole('button', { name: /^(Find jobs now|Search again)$/ }).click();
  await expect(page.getByTestId('discovery-done')).toBeVisible({ timeout: 90_000 });
  await expect.poll(async () => (await page.evaluate(() => window.rozgar.discovery.status())).state, { timeout: 90_000 }).toBe('idle');
  await expect(page.getByTestId('discovery-problems')).toContainText('Scoring');
  await checkBothThemes('setup discovery', 'setup-discovery');

  await page.getByRole('button', { name: 'Open the review queue' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Review queue' })).toBeVisible();
  await expect(page.getByTestId('return-bar')).toBeVisible();
  await expect(page.getByTestId('unscored-note')).toContainText('could not be scored');
  await checkBothThemes('empty queue, unscored', 'empty-queue');

  await page.getByRole('button', { name: 'Open Settings, AI' }).click();
  await expect(page.getByRole('tab', { name: 'AI', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId('return-back').click();
  await expect(page.getByTestId('step-discovery')).toBeVisible();
});

test('the queue at 1024×700: titles wrap to two lines and keep their full text (B3-A05)', async () => {
  test.setTimeout(150_000);
  const { page } = h;
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ current: 'discovery', skipped: [], completed: [], finished: true })), SETUP_STORAGE_KEY);
  await seedThroughIpc(h);
  await setMainGlobal(h.app, '__aiPerJob', true);
  await discover(h);
  await page.reload();
  await nav(page, 'Review').click();
  const cells = page.getByTestId('job-table').locator('.cell-title');
  await expect(cells.first()).toBeVisible();
  const info = await cells.evaluateAll((els) => els.map((e) => ({ title: e.getAttribute('title'), text: e.textContent, w: e.clientWidth })));
  expect(info.every((c) => c.title === c.text)).toBe(true);
  // Wide enough for real words, not "Lead So…".
  expect(Math.min(...info.map((c) => c.w))).toBeGreaterThan(120);
  await checkBothThemes('review queue', 'review');
});

test('sign-off with many blank required questions: count, collapsible list, approve in view (B3-A10)', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  test.setTimeout(240_000);
  const { page } = h;
  const job = (await queued(page)).find((i) => i.job.url === GEOTAB)!.job;
  await prepareInUi(page, job);
  const blanks = page.getByTestId('blank-required');
  await expect(blanks).toBeVisible();
  await expect(page.getByTestId('approval')).toContainText(/\d+ required questions are still blank\./);
  await expect(page.getByTestId('approve')).toBeInViewport();
  await blanks.locator('summary').click();
  await expect(blanks.locator('li').first()).toBeVisible();
  await checkBothThemes('sign-off with blanks', 'signoff-blanks');
  await page.getByTestId('blank-to-answers').click();
  await expect(page.getByRole('tab', { name: /Answers/ })).toHaveAttribute('aria-selected', 'true');
});

test('no CSP violations or renderer errors during the run', () => {
  expect(csp).toEqual([]);
  expect(h.consoleErrors.filter((e) => !/Download the React DevTools/.test(e))).toEqual([]);
});
