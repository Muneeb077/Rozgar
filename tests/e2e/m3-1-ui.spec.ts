/**
 * M3-1 acceptance through the real (unpackaged) app and its renderer:
 *
 *   discovery from fixtures (Run now in the UI) → the queue shows jobs → keyboard selection, text-only
 *   description → Skip removes one → Open posting (stubbed system browser) → Prepare opens the
 *   application screen → a fill whose tab is closed without a confirmation → "Did you submit?" in
 *   the applications list → Yes → Applied (+ tracker row).
 *
 * Plus a keyboard-only walkthrough of the three screens, axe checks (labels, roles, contrast) in light
 * and dark at 1024×700, screenshots for docs/loop/M3/screens/, and no CSP violation or renderer error
 * in the console.
 *
 * Nothing reaches the internet: the M2 flow seams (tests/integration/m2/e2e-seams.ts) answer HTTP from
 * fixtures, script the AI and route the Rozgar browser to a local mock ATS; the net guard records any
 * other attempt. Touch ID, dialogs and `shell.openExternal` are stubbed in main before any call;
 * `--use-mock-keychain` keeps the login keychain untouched.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import type { Page as BrowserPage } from 'playwright-core';
import { electron, expect, test, type ElectronApplication, type Page } from './net-guard';
import { skipFirstRunSetup } from './first-run';
import type { ReviewItem } from '../../src/shared/contracts';
import { detectTexEngine } from '../../src/main/resume/compiler';
import { defaultPages, startAtsMockServer, type AtsMockServer } from '../helpers/ats-mock-server';
import { MOCK_KEYCHAIN } from './launch-args';

test.describe.configure({ mode: 'serial' });

const appRoot = join(import.meta.dirname, '..', '..');
const SCREENS_DIR = join(appRoot, 'docs', 'loop', 'M3', 'screens');
const HOOTSUITE_DEV = 'https://job-boards.greenhouse.io/hootsuite/jobs/8359647';
const strip = (u: string) => u.replace(/^https:\/\//, '');
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

let dir: string;
let server: AtsMockServer;
let app: ElectronApplication;
let page: Page;
let hasTex = false;
const consoleProblems: string[] = [];

test.beforeAll(async () => {
  test.setTimeout(180_000);
  hasTex = (await detectTexEngine()) !== null;
  dir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-m3-1-'));
  const trackerDir = join(dir, 'tracker');
  mkdirSync(trackerDir);
  await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      outDir: join(dir, 'seams'),
      emptyOutDir: false,
      minify: false,
      target: 'node22',
      ssr: join(appRoot, 'tests', 'integration', 'm2', 'e2e-seams.ts'),
      rollupOptions: { output: { entryFileNames: 'seams.mjs', format: 'es' } },
    },
    ssr: { noExternal: true, external: ['electron'] },
  });
  server = await startAtsMockServer({
    ...defaultPages(),
    [strip(HOOTSUITE_DEV)]: 'greenhouse-hootsuite.html',
    [`${strip(HOOTSUITE_DEV)}/confirmation`]: 'greenhouse-confirmation.html',
  });
  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  env['ROZGAR_E2E_SEAMS'] = join(dir, 'seams', 'seams.mjs');
  env['ROZGAR_E2E_FIXTURES'] = join(appRoot, 'tests', 'fixtures');
  env['ROZGAR_E2E_ATS_ORIGIN'] = server.origin;
  app = await electron.launch({ args: [appRoot, `--user-data-dir=${join(dir, 'userData')}`, MOCK_KEYCHAIN], cwd: appRoot, env });
  page = await app.firstWindow();
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') consoleProblems.push(m.text());
  });
  await page.waitForLoadState('domcontentloaded');
  await skipFirstRunSetup(page);
  await page.evaluate(() => {
    const g = window as unknown as { __csp: string[] };
    g.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => g.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await app.evaluate(
    ({ dialog, shell, systemPreferences, BrowserWindow }, paths) => {
      const g = globalThis as Record<string, unknown>;
      g['__opened'] = [];
      const sp = systemPreferences as unknown as Record<string, unknown>;
      sp['canPromptTouchID'] = () => true;
      sp['promptTouchID'] = () => Promise.resolve();
      dialog.showOpenDialog = ((_w: unknown, o: Electron.OpenDialogOptions) =>
        Promise.resolve({ canceled: false, filePaths: [o.properties?.includes('openDirectory') ? paths.tracker : paths.tex] })) as typeof dialog.showOpenDialog;
      dialog.showMessageBox = () => Promise.resolve({ response: 0, checkboxChecked: false });
      shell.openExternal = (url: string) => {
        (g['__opened'] as string[]).push(url);
        return Promise.resolve();
      };
      BrowserWindow.getAllWindows()[0]?.setContentSize(1024, 700);
    },
    { tex: join(appRoot, 'tests', 'fixtures', 'resume', 'master.tex'), tracker: trackerDir },
  );

  // Setup the later cards' screens will do (settings, keys, profile, resume, tracker): through IPC.
  const view = await page.evaluate(() => window.rozgar.settings.get());
  await page.evaluate(
    (cur) =>
      window.rozgar.settings.set({
        discovery: {
          ...cur.discovery,
          scheduleTimes: [],
          sources: { greenhouse: { enabled: true }, lever: { enabled: false }, ashby: { enabled: false }, adzuna: { enabled: true }, jooble: { enabled: false }, jobbank: { enabled: false }, smartrecruiters: { enabled: false }, workable: { enabled: false }, recruitee: { enabled: false }, workday: { enabled: false } },
          searches: [{ label: 'Dev', keywords: ['developer'], roleFamily: 'tech', provinces: ['ON'], remoteCanadaOk: false }],
        },
        ai: { ...cur.ai, localOnly: false, providerByTask: { score: 'mock', tailor: 'mock', cover_letter: 'mock', answer: 'mock' } },
      }),
    view.settings,
  );
  await page.evaluate(() => window.rozgar.secrets.set({ name: 'adzuna_app_id', value: 'e2e-app-id' }));
  await page.evaluate(() => window.rozgar.secrets.set({ name: 'adzuna_app_key', value: 'e2e-app-key-000' }));
  await page.evaluate(() =>
    window.rozgar.profile.set({
      contact: { firstName: 'Jordan', lastName: 'Testperson', email: 'jordan.testperson@example.com', phone: '+1 416 555 0100', city: 'Toronto', province: 'ON' },
      workAuthorization: 'citizen',
      requiresSponsorship: false,
    }),
  );
  expect(await page.evaluate(() => window.rozgar.content.importTex())).not.toBeNull();
  expect(await page.evaluate(() => window.rozgar.settings.chooseTrackerFolder())).toEqual({ folder: trackerDir });
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  await server?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const queued = async (): Promise<ReviewItem[]> => (await page.evaluate(() => window.rozgar.jobs.list({ reviewStates: ['queued'], limit: 100 }))).items;

/** axe-core in the real renderer (computed styles, so contrast is checked too). */
async function axe(context: string): Promise<void> {
  await page.evaluate(AXE_SOURCE);
  const violations = await page.evaluate(async () => {
    const a = (window as unknown as { axe: { run(c: Document, o: unknown): Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> } }).axe;
    const r = await a.run(document, { resultTypes: ['violations'] });
    return r.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).slice(0, 5).join(' | ')}`);
  });
  expect(violations, `axe violations on ${context}`).toEqual([]);
}

async function setTheme(theme: 'light' | 'dark') {
  // Playwright emulates the colour scheme on the page (it overrides the OS / nativeTheme value).
  await page.emulateMedia({ colorScheme: theme });
  await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(theme === 'dark');
}

async function shot(name: string) {
  // M4-4: doc screenshots only on request (ROZGAR_DOC_SCREENS=1), so a normal run leaves the repo clean.
  if (process.env['ROZGAR_DOC_SCREENS'] !== '1') return;
  mkdirSync(SCREENS_DIR, { recursive: true });
  // Close toasts so the picture shows the screen.
  for (const b of await page.getByRole('button', { name: 'Dismiss message' }).all()) await b.click();
  await page.screenshot({ path: join(SCREENS_DIR, `${name}.png`), animations: 'disabled' });
}

test('review queue: Run now in the UI fills the queue from fixtures', async () => {
  test.setTimeout(120_000);
  await expect(page.getByRole('heading', { level: 2, name: 'Review queue' })).toBeVisible();
  await expect(page.getByText('Nothing to review right now.')).toBeVisible();
  await page.getByRole('button', { name: 'Run discovery now' }).click();
  await expect(page.getByTestId('job-table')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('discovery-status')).toContainText('Last run', { timeout: 60_000 });
  const ids = (await queued()).map((i) => i.job.id);
  expect(ids.length).toBeGreaterThan(2);
  await expect(page.getByTestId('job-table').locator('tbody tr')).toHaveCount(ids.length);
  await expect(page.getByTestId('queue-count')).toHaveText(`${ids.length} jobs`);
  await expect(app.evaluate(() => (globalThis as unknown as { __flow: { unknown: string[] } }).__flow.unknown)).resolves.toEqual([]);
});

test('keyboard: select jobs with the arrow keys; the description is plain text', async () => {
  const rows = page.getByTestId('job-table').locator('button.row-select');
  await rows.first().focus();
  const firstTitle = await page.getByTestId('job-detail').getByRole('heading', { level: 3 }).textContent();
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(1)).toBeFocused();
  await expect(rows.nth(1)).toHaveAttribute('aria-current', 'true');
  await expect(page.getByTestId('job-detail').getByRole('heading', { level: 3 })).not.toHaveText(firstTitle ?? '');
  await page.keyboard.press('ArrowUp');
  await expect(page.getByTestId('job-detail').getByRole('heading', { level: 3 })).toHaveText(firstTitle ?? '');
  // SECURITY §4.4: only <p> elements with text inside the description, never source markup.
  const desc = await page.getByTestId('job-description').evaluate((el) => ({
    tags: [...new Set([...el.querySelectorAll('*')].map((e) => e.tagName))],
    text: el.textContent ?? '',
  }));
  expect(desc.tags).toEqual(['P']);
  expect(desc.text.length).toBeGreaterThan(100);
  expect(desc.text).not.toMatch(/<\/?(p|div|script|li|ul|strong)\b/i);
});

test('skip removes the job from the queue', async () => {
  const before = await queued();
  const target = before.find((i) => i.job.url !== HOOTSUITE_DEV && i.job.applyEmail == null)!;
  const label = new RegExp(`^${target.job.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} at ${target.job.companyName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
  await page.getByRole('button', { name: label }).first().click();
  await expect(page.getByTestId('job-detail').getByRole('heading', { level: 3 })).toHaveText(target.job.title);
  await page.getByTestId('job-detail').getByRole('button', { name: 'Skip' }).click();
  await expect(page.getByText(`Skipped ${target.job.title} at ${target.job.companyName}.`)).toBeVisible();
  await expect(page.getByTestId('job-table').locator('tbody tr')).toHaveCount(before.length - 1);
  // Focus stays in the list.
  await expect(page.locator('[data-testid="job-table"] button.row-select[tabindex="0"]')).toBeFocused();
  const after = await queued();
  expect(after.map((i) => i.job.id)).not.toContain(target.job.id);
  const skipped = await page.evaluate(() => window.rozgar.jobs.list({ reviewStates: ['skipped'] }));
  expect(skipped.items.map((i) => i.job.id)).toEqual([target.job.id]);
  await page.getByLabel('Show').selectOption('skipped');
  await expect(page.getByTestId('job-table').locator('tbody tr')).toHaveCount(1);
  await page.getByLabel('Show').selectOption('queued');
  await expect(page.getByTestId('job-table').locator('tbody tr')).toHaveCount(before.length - 1);
});

test('Open posting goes to the system browser through main; Prepare opens the application screen', async () => {
  const hoot = (await queued()).find((i) => i.job.url === HOOTSUITE_DEV)!;
  await page.getByRole('button', { name: new RegExp(`^${hoot.job.title.replace(/[()]/g, '.')} at Hootsuite`) }).first().click();
  await page.getByTestId('job-detail').getByRole('button', { name: 'Open posting' }).click();
  await expect.poll(() => app.evaluate(() => (globalThis as Record<string, unknown>)['__opened'] as string[])).toEqual([HOOTSUITE_DEV]);
  await page.getByTestId('job-detail').getByRole('button', { name: 'Prepare application' }).click();
  // M3-2: the application screen starts preparing the job (the review screen itself is covered by m3-2-*.spec.ts).
  await expect(page.getByRole('heading', { level: 2, name: /^(Preparing application|Review and approve)$/ })).toBeFocused();
  await expect(page.getByTestId('application-screen')).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Review queue' })).toBeVisible();
});

test('"Did you submit?": a fill whose tab closed without confirmation → Yes → Applied', async () => {
  test.skip(!hasTex, 'needs a TeX engine (pdflatex or tectonic) to build the resume PDF');
  test.setTimeout(150_000);
  const hoot = (await queued()).find((i) => i.job.url === HOOTSUITE_DEV)!.job;
  // Prepare / approve / fill belong to the application screen (M3-2): driven through IPC here.
  const prepared = await page.evaluate((id) => window.rozgar.applications.prepare({ jobId: id }), hoot.id);
  await page.evaluate((a) => window.rozgar.applications.approve({ applicationId: a.id, revision: a.revision }), prepared.application);
  const filled = await page.evaluate((id) => window.rozgar.applications.fill({ jobId: id }), hoot.id);
  expect(filled).toMatchObject({ outcome: 'browser_filled', application: { status: 'filled' } });
  // The user closes the filled form without submitting: no confirmation page is ever seen.
  await app.evaluate(async () => {
    await (globalThis as unknown as { __flow: { pages: BrowserPage[] } }).__flow.pages.at(-1)!.close();
  });
  await expect.poll(() => page.evaluate(() => window.rozgar.applications.pendingConfirmations()), { timeout: 30_000 }).toEqual([
    expect.objectContaining({ applicationId: prepared.application.id, reason: 'page_closed' }),
  ]);
  expect(server.submitClicks()).toEqual([]);

  // Keyboard shortcut to the applications list; the sidebar shows one waiting answer.
  await page.keyboard.press('ControlOrMeta+2');
  await expect(page.getByRole('heading', { level: 2, name: 'Applications' })).toBeFocused();
  await expect(page.getByRole('navigation', { name: 'Main' }).getByText('waiting for your answer')).toHaveCount(1, { timeout: 10_000 });
  const prompt = page.getByTestId('pending-confirmations');
  await expect(prompt).toContainText(`Did you submit your application for ${hoot.title} at Hootsuite?`);
  await expect(prompt).toContainText('tab was closed');
  await expect(page.getByTestId('group-filled')).toContainText(hoot.title);
  await shot('m3-1-applications-prompt-light');
  await prompt.getByRole('button', { name: /^Yes, I submitted/ }).click();
  await expect(page.getByText(/Marked as applied: .* Tracker row RZ-\d+\./)).toBeVisible();
  await expect(prompt).toHaveCount(0);
  await expect(page.getByTestId('group-Applied')).toContainText(hoot.title);
  await expect(page.getByTestId('group-Applied')).toContainText(`RZ-${prepared.application.id}`);
  const [applied] = await page.evaluate(() => window.rozgar.applications.list({ statuses: ['Applied'] }));
  expect(applied).toMatchObject({ application: { id: prepared.application.id, status: 'Applied', trackerRowId: `RZ-${prepared.application.id}` } });
  expect(await page.evaluate(() => window.rozgar.applications.pendingConfirmations())).toEqual([]);
});

test('keyboard-only walkthrough of the shell, queue and applications list', async () => {
  await page.keyboard.press('ControlOrMeta+1');
  await expect(page.getByRole('heading', { level: 2, name: 'Review queue' })).toBeFocused();
  // The skip link comes before the sidebar and jumps to the screen title.
  await page.getByRole('button', { name: 'Review' }).focus();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('link', { name: 'Skip to screen' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 2, name: 'Review queue' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('button', { name: 'Settings' })).toBeFocused();
  await page.getByRole('button', { name: 'Review' }).focus();
  await page.keyboard.press('Tab');
  // M5-4: the Watchlist sits between Review and Applications in the sidebar.
  await expect(page.getByRole('button', { name: /^Watchlist/ })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: /^Applications/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 2, name: 'Applications' })).toBeFocused();
  // Tab from the title reaches the search and then the first "Open" button.
  await page.keyboard.press('Tab');
  await expect(page.getByRole('searchbox', { name: 'Search applications' })).toBeFocused();
  await expect(page.getByTestId('group-Applied')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: /^Open / }).first()).toBeFocused();
  await page.keyboard.press('Enter');
  // B3-A13: "Application" is only the loading title; wait for the stable one.
  await expect(page.getByRole('heading', { level: 2, name: 'Review and approve' })).toBeFocused();
  await page.keyboard.press('ControlOrMeta+1');
  await expect(page.getByRole('heading', { level: 2, name: 'Review queue' })).toBeFocused();
  // Tab order on the queue: discovery, filters, then the list (one stop), then the detail actions.
  await expect(page.getByTestId('job-detail')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Run discovery now' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('.discovery-history summary')).toBeFocused();
  for (const name of ['Show', 'Search', 'Minimum match', 'Sort']) {
    await page.keyboard.press('Tab');
    await expect(page.getByLabel(name, { exact: true })).toBeFocused();
  }
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'More filters' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('[data-testid="job-table"] button.row-select[tabindex="0"]')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('job-detail').getByRole('button', { name: 'Prepare application' })).toBeFocused();
  for (const s of ['Content', 'Profile', 'Settings']) {
    await page.getByRole('button', { name: s }).press('Enter');
    await expect(page.getByRole('heading', { level: 2, name: s })).toBeFocused();
  }
});

test('axe (labels, roles, contrast) in light and dark at 1024×700; screenshots', async () => {
  test.setTimeout(90_000);
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme);
    await page.keyboard.press('ControlOrMeta+1');
    await expect(page.getByTestId('job-detail')).toBeVisible();
    await axe(`review (${theme})`);
    await page.getByRole('button', { name: 'More filters' }).click();
    await axe(`review with more filters (${theme})`);
    await page.getByRole('button', { name: 'Fewer filters' }).click();
    await page.keyboard.press('ControlOrMeta+2');
    await expect(page.getByTestId('group-Applied')).toBeVisible();
    await axe(`applications (${theme})`);
  }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800));
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme);
    await page.keyboard.press('ControlOrMeta+1');
    await page.getByTestId('job-table').locator('button.row-select').first().click();
    await shot(`m3-1-review-${theme}`);
    await page.keyboard.press('ControlOrMeta+2');
    await expect(page.getByTestId('group-Applied')).toBeVisible();
    await shot(`m3-1-applications-${theme}`);
  }
  await setTheme('light');
});

test('no CSP violations or renderer errors during the run', async () => {
  expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
  expect(consoleProblems).toEqual([]);
});
