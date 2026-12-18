/**
 * M3-5: every SYSTEM_DESIGN §3 flow driven through the UI of the real (unpackaged) app, starting from
 * an empty profile:
 *
 *   1. first start opens the setup (empty profile starts cleanly), resumable, axe light + dark;
 *      import resume → details → AI (Ollama status from a fake local Ollama) → tracker folder →
 *      Adzuna keys + Gmail (fake Google) → first discovery run → finish → review queue (§3.1);
 *   2. assisted apply (§3.2): queue → prepare → review → approve → fill (mock ATS form, never
 *      submits) → the scripted user submits → Applied, and a row in Tracker.xlsx;
 *   3. screening questions captured before prepare: the Answers tab shows them with their sources,
 *      a blank required question blocks approval until acknowledged, fill fills the answers;
 *   4. email (§3.3): Gmail draft (one draft, never sent) → I submitted it → Applied + tracker row;
 *   5. prepare-only: the posting opens in the user's browser → I submitted it → Applied;
 *   6. "Did you submit?": the filled tab is closed without a confirmation → Yes → Applied;
 *   7. tracker read-back (§3.4): Interview set in Tracker.xlsx shows in the Applications list;
 *   8. wipe from Settings → the next start is a fresh profile on the setup again.
 *
 * Nothing reaches the internet: the M3-5 seams answer HTTP from fixtures / the fake Google (incl. the
 * Geotab question API), script the AI (MockProvider) and route the Rozgar browser to the local mock
 * ATS; the net guard fails the test on anything else. Touch ID, every native dialog, `shell.openExternal`,
 * `app.relaunch` and `app.exit` are stubbed in main; `--use-mock-keychain` keeps the login keychain
 * untouched. Setup that no screen owns (which sources to poll, the test AI provider, the cooldown) is
 * done through IPC and says so.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import type { Page as BrowserPage } from 'playwright-core';
import { electron, expect, test, type ElectronApplication, type Page } from './net-guard';
import type { ReviewItem } from '../../src/shared/contracts';
import { detectTexEngine } from '../../src/main/resume/compiler';
import { FAKE_CLIENT } from '../helpers/fake-google';
import { defaultPages, startAtsMockServer, type AtsMockServer } from '../helpers/ats-mock-server';
import { MOCK_KEYCHAIN } from './launch-args';
import { SETUP_STORAGE_KEY } from './first-run';

test.describe.configure({ mode: 'serial' });

const appRoot = join(import.meta.dirname, '..', '..');
const SCREENS_DIR = join(appRoot, 'docs', 'loop', 'M3', 'screens');
const HOOT_DEV = 'https://job-boards.greenhouse.io/hootsuite/jobs/8359647';
const HOOT_OTHERS = ['https://job-boards.greenhouse.io/hootsuite/jobs/8360176', 'https://job-boards.greenhouse.io/hootsuite/jobs/8352887'];
const GEOTAB = 'https://job-boards.greenhouse.io/geotab/jobs/5422219008';
const strip = (u: string) => u.replace(/^https:\/\//, '');
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

type Flow = {
  pages: BrowserPage[];
  google: { drafts: { mime: string }[]; requests: { url: URL; method: string }[] };
  unknown: string[];
  questionRequests: string[];
};

let dir: string;
let userData: string;
let trackerDir: string;
let server: AtsMockServer;
let ollama: Server;
let ollamaUrl: string;
let app: ElectronApplication;
let page: Page;
let hasTex = false;
const consoleErrors: string[] = [];
const cspViolations: string[] = [];

const env = (): Record<string, string> => {
  const e = { ...process.env } as Record<string, string>;
  delete e['ELECTRON_RENDERER_URL'];
  e['ROZGAR_E2E_SEAMS'] = join(dir, 'seams', 'seams.mjs');
  e['ROZGAR_E2E_FIXTURES'] = join(appRoot, 'tests', 'fixtures');
  e['ROZGAR_E2E_ATS_ORIGIN'] = server.origin;
  return e;
};

async function launch(): Promise<void> {
  app = await electron.launch({ args: [appRoot, `--user-data-dir=${userData}`, MOCK_KEYCHAIN], cwd: appRoot, env: env() });
  page = await app.firstWindow();
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => consoleErrors.push(e.message));
  await page.waitForLoadState('domcontentloaded');
  await watchCsp();
  await app.evaluate(
    ({ app: electronApp, dialog, shell, systemPreferences, BrowserWindow }, paths) => {
      const g = globalThis as Record<string, unknown>;
      g['__opened'] = [];
      g['__messages'] = [];
      g['__exits'] = 0;
      const sp = systemPreferences as unknown as Record<string, unknown>;
      // Never a real Touch ID / password prompt.
      sp['canPromptTouchID'] = () => true;
      sp['promptTouchID'] = () => Promise.resolve();
      dialog.showOpenDialog = ((_w: unknown, o: Electron.OpenDialogOptions) =>
        Promise.resolve({ canceled: false, filePaths: [o.properties?.includes('openDirectory') ? paths.tracker : paths.tex] })) as typeof dialog.showOpenDialog;
      dialog.showMessageBox = ((...args: unknown[]) => {
        const opts = (args.length > 1 ? args[1] : args[0]) as Electron.MessageBoxOptions;
        (g['__messages'] as string[]).push(String(opts.message));
        return Promise.resolve({ response: 0, checkboxChecked: false });
      });
      shell.openExternal = (url: string) => {
        const flow = g['__flow'] as { google: { browser(u: string): Promise<unknown> } };
        if (url.startsWith('https://accounts.google.com/')) setTimeout(() => void flow.google.browser(url), 20);
        else (g['__opened'] as string[]).push(url);
        return Promise.resolve();
      };
      // The wipe restarts the app: keep this process up so the spec can read the result.
      electronApp.relaunch = () => undefined;
      electronApp.exit = () => {
        g['__exits'] = (g['__exits'] as number) + 1;
      };
      BrowserWindow.getAllWindows()[0]?.setContentSize(1024, 700);
    },
    { tex: join(appRoot, 'tests', 'fixtures', 'resume', 'master.tex'), tracker: trackerDir },
  );
}

async function watchCsp(): Promise<void> {
  await page.exposeFunction('__reportCsp', (v: string) => cspViolations.push(v)).catch(() => undefined);
  const install = () =>
    document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __reportCsp(v: string): void }).__reportCsp(`${e.violatedDirective} ${e.blockedURI}`));
  await page.addInitScript(install);
  await page.evaluate(install);
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  hasTex = (await detectTexEngine()) !== null;
  dir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-m3-5-'));
  userData = join(dir, 'userData');
  trackerDir = join(dir, 'tracker');
  mkdirSync(trackerDir);
  await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      outDir: join(dir, 'seams'),
      emptyOutDir: false,
      minify: false,
      target: 'node22',
      ssr: join(appRoot, 'tests', 'integration', 'm3-5', 'seams.ts'),
      rollupOptions: { output: { entryFileNames: 'seams.mjs', format: 'es' } },
    },
    ssr: { noExternal: true, external: ['electron'] },
  });
  const pages = { ...defaultPages() };
  for (const u of [HOOT_DEV, ...HOOT_OTHERS]) {
    pages[strip(u)] = 'greenhouse-hootsuite.html';
    pages[`${strip(u)}/confirmation`] = 'greenhouse-confirmation.html';
  }
  pages[strip(GEOTAB)] = 'greenhouse-geotab.html';
  pages[`${strip(GEOTAB)}/confirmation`] = 'greenhouse-confirmation.html';
  server = await startAtsMockServer(pages);
  // A stand-in for Ollama on this computer: only the model list (no chat; the flows use the test AI).
  ollama = createServer((req, res) => {
    if (req.url === '/api/tags') res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ models: [{ name: 'llama3.1:8b' }, { name: 'qwen2.5:14b' }] }));
    else res.writeHead(404).end();
  });
  await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', r));
  ollamaUrl = `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`;
  await launch();
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  await server?.close();
  await new Promise((r) => ollama?.close(r));
  if (dir) rmSync(dir, { recursive: true, force: true });
});

/** Runs `fn` in main with the seams' `__flow` (the opened pages, the fakes). */
const flow = <T>(fn: (f: Flow) => T | Promise<T>): Promise<T> =>
  app.evaluate<T>(`(${fn.toString()})(globalThis.__flow)`);

const queued = async (): Promise<ReviewItem[]> => (await page.evaluate(() => window.rozgar.jobs.list({ reviewStates: ['queued'], limit: 100 }))).items;

async function settle(): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(async () => {
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return document.getAnimations().filter((a) => a.playState === 'running').length;
      }),
    )
    .toBe(0);
}

async function axe(context: string): Promise<void> {
  await settle();
  await page.evaluate(AXE_SOURCE);
  const violations = await page.evaluate(async () => {
    const a = (window as unknown as { axe: { run(c: Document, o: unknown): Promise<{ violations: { id: string; impact: string; nodes: { target: string[] }[] }[] }> } }).axe;
    const r = await a.run(document, { resultTypes: ['violations'] });
    return r.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).slice(0, 5).join(' | ')}`);
  });
  expect(violations, `axe violations on ${context}`).toEqual([]);
}

async function setTheme(theme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme: theme });
  await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(theme === 'dark');
  await settle();
}

async function shot(name: string) {
  // M4-4: doc screenshots only on request (ROZGAR_DOC_SCREENS=1), so a normal run leaves the repo clean.
  if (process.env['ROZGAR_DOC_SCREENS'] !== '1') return;
  mkdirSync(SCREENS_DIR, { recursive: true });
  const dismiss = page.getByRole('button', { name: 'Dismiss message' });
  for (let i = 0; i < 10 && (await dismiss.count()) > 0; i++) await dismiss.first().click({ timeout: 2_000 }).catch(() => undefined);
  await settle();
  await page.screenshot({ path: join(SCREENS_DIR, `${name}.png`), animations: 'disabled' });
}

/** Light and dark: axe (incl. contrast) and a screenshot each. */
async function checkBothThemes(context: string, screenshot: string | null) {
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme);
    await axe(`${context} (${theme})`);
    if (screenshot) await shot(`${screenshot}-${theme}`);
  }
  await setTheme('light');
}

/**
 * Tracker.xlsx read and edited with ExcelJS in a separate Node process (ExcelJS does not load under
 * Playwright's module loader), independently of the app's tracker code.
 */
type TrackerRow = { status: string; company: string; position: string };
function excel(op: 'read' | 'setStatus', arg: { id?: string; status?: string } = {}): Record<string, TrackerRow> {
  const script = `
const ExcelJS = require('exceljs');
const [file, op, id, status] = process.argv.slice(1);
(async () => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = wb.worksheets[0];
  const header = ws.getRow(1).values.map((v) => String(v ?? ''));
  const col = (n) => header.indexOf(n);
  const out = {};
  ws.eachRow((row, n) => {
    if (n === 1) return;
    const v = row.values;
    const rid = String(v[col('Rozgar ID')] ?? '');
    if (op === 'setStatus' && rid === id) row.getCell(col('Status')).value = status;
    if (rid) out[rid] = { status: String(row.getCell(col('Status')).value ?? ''), company: String(v[col('Company')] ?? ''), position: String(v[col('Position')] ?? '') };
  });
  if (op === 'setStatus') await wb.xlsx.writeFile(file);
  process.stdout.write(JSON.stringify(out));
})();`;
  const stdout = execFileSync(process.execPath, ['-e', script, join(trackerDir, 'Tracker.xlsx'), op, arg.id ?? '', arg.status ?? ''], { cwd: appRoot, encoding: 'utf8', timeout: 30_000 });
  return JSON.parse(stdout) as Record<string, TrackerRow>;
}

const nav = (name: string) => page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: new RegExp(`^${name}`) });
const pane = () => page.getByTestId('setup-pane');
const approvalHeadline = () => page.getByTestId('approval-headline');

/** Opens the review queue, selects the job and clicks Prepare. */
async function prepareInUi(job: ReviewItem['job']) {
  await nav('Review').click();
  await expect(page.getByRole('heading', { level: 2, name: 'Review queue' })).toBeVisible();
  await page.getByRole('button', { name: new RegExp(`^${escape(job.title)} at ${escape(job.companyName)}`) }).first().click();
  await page.getByTestId('job-detail').getByRole('button', { name: 'Prepare application' }).click();
  await expect(page.getByTestId('application-screen')).toBeVisible();
  await expect(page.getByTestId('resume-diff')).toBeVisible({ timeout: 120_000 });
}

async function addSecret(scope: ReturnType<Page['getByTestId']>, label: string, value: string) {
  await scope.getByRole('button', { name: `Add ${label}` }).click();
  const input = scope.getByLabel(label, { exact: true });
  await input.fill(value);
  await input.press('Enter');
  await expect(scope.getByRole('button', { name: `Replace ${label}` })).toBeVisible();
}

const applicationOf = async (jobId: number) => (await page.evaluate(() => window.rozgar.applications.list())).find((i) => i.application.jobId === jobId)!.application;

// -------------------------------------------------------------------------------------------------

test('first start: the setup opens on an empty profile, keeps its place, and every step works through the UI', async () => {
  test.setTimeout(240_000);
  // An empty profile starts cleanly, on the setup.
  await expect(page.getByRole('heading', { level: 2, name: 'Set up Rozgar' })).toBeVisible();
  await expect(page.getByTestId('step-resume')).toBeVisible();
  expect(await page.evaluate(() => window.rozgar.content.list())).toEqual([]);
  expect(consoleErrors).toEqual([]);
  await checkBothThemes('setup, first step', 'm3-5-setup-resume');

  // Fixture setup no step owns: which sources to poll, no background schedule, the local stand-in
  // Ollama's address, no company cooldown (several applications at Hootsuite in one run).
  const cur = (await page.evaluate(() => window.rozgar.settings.get())).settings;
  await page.evaluate(
    ({ cur, ollamaUrl }) =>
      window.rozgar.settings.set({
        discovery: {
          ...cur.discovery,
          scheduleTimes: [],
          companyCooldownDays: 0,
          sources: { greenhouse: { enabled: true }, lever: { enabled: false }, ashby: { enabled: false }, adzuna: { enabled: false }, jooble: { enabled: false }, jobbank: { enabled: false }, smartrecruiters: { enabled: false }, workable: { enabled: false }, recruitee: { enabled: false }, workday: { enabled: false } },
          searches: [{ label: 'Dev', keywords: ['developer'], roleFamily: 'tech', provinces: ['ON'], remoteCanadaOk: false }],
        },
        ai: { ...cur.ai, ollama: { baseUrl: ollamaUrl, model: '' } },
      }),
    { cur, ollamaUrl },
  );

  // 1. Master resume (main's file dialog is stubbed to the fixture).
  await pane().getByRole('button', { name: 'Import master resume…' }).click();
  await expect(page.getByTestId('setup-import-result')).toContainText('Master resume:');
  await expect(page.getByTestId('resume-done')).toContainText('from your resume are in your content pool');
  await expect(page.getByTestId('setup-step-resume')).toHaveAttribute('data-state', 'done');
  await page.getByTestId('setup-next').click();

  // 2. Details: validation first, then saved.
  await expect(page.getByTestId('step-profile')).toBeVisible();
  await pane().getByRole('button', { name: 'Save details' }).click();
  await expect(pane().getByText('Enter your first name.')).toBeVisible();
  await pane().getByLabel('First name').fill('Jordan');
  await pane().getByLabel('Last name').fill('Testperson');
  await pane().getByLabel('Email').fill('jordan.testperson@example.com');
  await pane().getByLabel('Phone').fill('+1 416 555 0100');
  await pane().getByLabel('City').fill('Toronto');
  await pane().getByLabel('Province or territory').selectOption('ON');
  await pane().getByLabel('Status in Canada').selectOption('citizen');
  await pane().getByLabel('Do you need visa sponsorship?').selectOption('no');
  await checkBothThemes('setup, details', 'm3-5-setup-details');
  await pane().getByRole('button', { name: 'Save details' }).click();
  await expect(page.getByTestId('setup-step-profile')).toHaveAttribute('data-state', 'done');
  await page.getByTestId('setup-next').click();
  await expect(page.getByTestId('step-ai')).toBeVisible();

  // Resumable: a restart of the renderer comes back to the same step.
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await expect(page.getByTestId('step-ai')).toBeVisible();
  expect(JSON.parse((await page.evaluate((k) => localStorage.getItem(k), SETUP_STORAGE_KEY))!)).toMatchObject({ current: 'ai', finished: false });
  await expect(page.getByTestId('setup-step-resume')).toHaveAttribute('data-state', 'done');

  // 3. AI on this computer: the status of the (stand-in) Ollama and its models.
  await expect(page.getByTestId('ollama-status')).toContainText('Ollama is running');
  await expect(page.getByTestId('ollama-status')).toContainText('2 models installed: llama3.1:8b, qwen2.5:14b');
  await expect(pane().getByLabel('Model')).toHaveValue('llama3.1:8b');
  await checkBothThemes('setup, AI', 'm3-5-setup-ai');
  await pane().getByRole('button', { name: 'Use Ollama' }).click();
  await expect(page.getByTestId('ai-done')).toBeVisible();
  const ai = (await page.evaluate(() => window.rozgar.settings.get())).settings.ai;
  expect(ai).toMatchObject({ localOnly: true, providerByTask: { score: 'ollama', tailor: 'ollama', cover_letter: 'ollama', answer: 'ollama' }, ollama: { model: 'llama3.1:8b' } });
  // The stand-in cannot chat: the flows below run on the scripted test AI.
  await page.evaluate((a) => window.rozgar.settings.set({ ai: { ...a, providerByTask: { score: 'mock', tailor: 'mock', cover_letter: 'mock', answer: 'mock' } } }), ai);
  await page.getByTestId('setup-next').click();

  // 4. Tracker folder (main's folder dialog is stubbed).
  await expect(page.getByTestId('step-tracker')).toBeVisible();
  await pane().getByRole('button', { name: 'Choose folder…' }).click();
  await expect(page.getByTestId('tracker-done')).toContainText(trackerDir);
  await expect.poll(() => existsSync(join(trackerDir, 'Tracker.xlsx')), { timeout: 30_000 }).toBe(true);
  await page.getByTestId('setup-next').click();

  // 5. Adzuna keys and Gmail at the fake Google.
  const extras = page.getByTestId('step-extras');
  await expect(extras).toBeVisible();
  await addSecret(extras, 'Adzuna App ID', 'e2e-app-id');
  await addSecret(extras, 'Adzuna App key', 'e2e-app-key-000');
  await extras.getByRole('button', { name: 'Turn on Adzuna' }).click();
  await expect(page.getByTestId('adzuna-on')).toContainText('Adzuna is on.');
  await addSecret(extras, 'Google OAuth client ID', FAKE_CLIENT.clientId);
  await addSecret(extras, 'Google OAuth client secret', FAKE_CLIENT.clientSecret);
  await extras.getByRole('button', { name: 'Connect Gmail' }).click();
  await expect(page.getByTestId('gmail-connected')).toContainText('jordan.testperson@example.com', { timeout: 20_000 });
  await expect(page.getByTestId('setup-step-extras')).toHaveAttribute('data-state', 'done');
  const dom = await page.evaluate(() => document.documentElement.outerHTML);
  expect(dom).not.toContain(FAKE_CLIENT.clientSecret);
  expect(dom).not.toContain('e2e-app-key-000');
  await checkBothThemes('setup, Adzuna and Gmail', null);
  await page.getByTestId('setup-next').click();

  // 6. First discovery run (§3.1), from the fixtures.
  await expect(page.getByTestId('step-discovery')).toBeVisible();
  await pane().getByRole('button', { name: 'Find jobs now' }).click();
  await expect(page.getByTestId('discovery-done')).toContainText('new', { timeout: 90_000 });
  await expect(page.getByTestId('setup-step-discovery')).toHaveAttribute('data-state', 'done');
  await checkBothThemes('setup, first search', 'm3-5-setup-discovery');
  expect((await queued()).length).toBeGreaterThan(2);
  await page.getByTestId('setup-finish').click();
  await expect(page.getByRole('heading', { level: 2, name: 'Review queue' })).toBeVisible();
  await expect(page.getByTestId('job-table')).toBeVisible();
  expect(JSON.parse((await page.evaluate((k) => localStorage.getItem(k), SETUP_STORAGE_KEY))!)).toMatchObject({ finished: true });
  // Finished: a restart opens the review queue.
  await page.reload();
  await expect(page.getByRole('heading', { level: 2, name: 'Review queue' })).toBeVisible();
  expect(await flow((f) => f.unknown)).toEqual([]);
});

test('assisted apply (§3.2): queue → prepare → review → approve → fill → the user submits → Applied + tracker row', async () => {
  test.skip(!hasTex, 'needs a TeX engine (pdflatex or tectonic) to build the resume PDF');
  test.setTimeout(240_000);
  const job = (await queued()).find((i) => i.job.url === HOOT_DEV)!.job;
  await prepareInUi(job);
  await expect(page.getByTestId('ats-report')).toContainText('ATS check passed');
  await expect(approvalHeadline()).toHaveText(/^Not approved yet \(version 1\)/);
  await expect(page.getByTestId('action-fill')).toBeDisabled();
  await page.getByTestId('approve').click();
  await expect(approvalHeadline()).toHaveText(/^Approved \(version 1\)/);
  await page.getByTestId('action-fill').click();
  await expect(page.getByTestId('fill-result')).toContainText('Form filled, not submitted', { timeout: 60_000 });

  const form = await flow(async (f) => {
    const p = f.pages.at(-1)!;
    const m = await p.evaluate(() => (globalThis as unknown as { __atsMock?: { submitClicks: unknown[]; submits: number } }).__atsMock);
    return { url: p.url(), first: await p.locator('#first_name').inputValue(), email: await p.locator('#email').inputValue(), submits: m ? m.submitClicks.length + m.submits : -1 };
  });
  expect(form).toEqual({ url: HOOT_DEV, first: 'Jordan', email: 'jordan.testperson@example.com', submits: 0 });
  expect(server.posts).toEqual([]);

  await flow(async (f) => {
    await f.pages.at(-1)!.click('#application-form button[type="submit"]');
  });
  await expect(page.locator('.review-badges')).toContainText('Applied', { timeout: 30_000 });
  expect(server.posts).toHaveLength(1);
  const appl = await applicationOf(job.id);
  expect(appl).toMatchObject({ status: 'Applied', trackerRowId: `RZ-${appl.id}` });
  await expect.poll(() => excel('read')[`RZ-${appl.id}`]?.status, { timeout: 30_000 }).toBe('Applied');
  expect(excel('read')[`RZ-${appl.id}`]).toMatchObject({ company: 'Hootsuite', position: job.title });
});

test('screening questions: captured before prepare, shown with their sources; a blank required one blocks approval until acknowledged; fill fills the answers', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  test.setTimeout(240_000);
  const job = (await queued()).find((i) => i.job.url === GEOTAB)?.job;
  expect(job, 'the Geotab posting is in the queue').toBeTruthy();
  await prepareInUi(job!);
  expect(await flow((f) => f.questionRequests)).toEqual(['GET /v1/boards/geotab/jobs/5422219008?questions=true']);

  // The Answers tab: the form's questions in order, each with where its answer comes from.
  await page.getByRole('tab', { name: /Answers/ }).click();
  const tab = page.getByTestId('answers-tab');
  await expect(tab).toContainText('Questions in the order the form asks them');
  const rows = tab.locator('.answer-row');
  expect(await rows.count()).toBeGreaterThan(10);
  await expect(tab).toContainText('Are you legally authorized to work in the region');
  await expect(tab).toContainText('How did you hear about Geotab?');
  await expect(tab.getByText('From your Profile').first()).toBeVisible();
  await expect(tab.getByText('For you to answer').first()).toBeVisible();
  await expect(tab.getByText('Never sent to AI').first()).toBeVisible();
  const auth = rows.filter({ hasText: 'Are you legally authorized to work in the region' });
  await expect(auth).toContainText('From your Profile');

  // A blank required question: approval waits for the acknowledgement.
  await expect(tab.getByText('Required, still blank').first()).toBeVisible();
  const approve = page.getByTestId('approve');
  await expect(approve).toBeDisabled();
  await expect(page.getByTestId('approval')).toContainText('still blank');
  await checkBothThemes('review, answers tab', 'm3-5-answers');
  await page.getByLabel('I will answer the blank required questions on the form myself.').check();
  await expect(approve).toBeEnabled();
  await approve.click();
  await expect(approvalHeadline()).toHaveText(/^Approved \(version 1\)/);

  // Fill: Profile answers land in the form; blanks are left (and listed) for the user.
  await page.getByTestId('action-fill').click();
  await expect(page.getByTestId('fill-result')).toContainText('Form filled, not submitted', { timeout: 60_000 });
  await expect(page.getByTestId('left-blank')).toContainText('(required)');
  const filled = await flow(async (f) => {
    const p = f.pages.at(-1)!;
    const label = (text: string) => p.locator('label', { hasText: text }).first();
    const valueFor = async (text: string) => {
      const id = await label(text).getAttribute('for');
      if (!id) return null;
      const el = p.locator(`[id="${id}"]`);
      return (await el.count()) > 0 ? el.inputValue().catch(() => null) : null;
    };
    const m = await p.evaluate(() => (globalThis as unknown as { __atsMock?: { submitClicks: unknown[]; submits: number } }).__atsMock);
    return {
      url: p.url(),
      first: await p.locator('#first_name').inputValue(),
      city: await valueFor('City & Country in which you are currently located'),
      auth: await valueFor('Are you legally authorized to work'),
      submits: m ? m.submitClicks.length + m.submits : -1,
    };
  });
  expect(filled.url).toBe(GEOTAB);
  expect(filled.first).toBe('Jordan');
  expect(filled.submits).toBe(0);
  // At least one screening answer from the Profile reached the form.
  expect([filled.city, filled.auth].some((v) => typeof v === 'string' && v.trim() !== ''), JSON.stringify(filled)).toBe(true);
  await shot('m3-5-questions-filled-light');
  expect(server.posts).toHaveLength(1);
});

test('email (§3.3): Gmail draft (one, never sent) → I submitted it → Applied + tracker row', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  test.setTimeout(180_000);
  const job = (await queued()).find((i) => i.job.applyEmail === 'hiring@northwind.example.ca')!.job;
  await prepareInUi(job);
  await expect(page.getByTestId('action-gmail_draft')).toBeDisabled();
  await page.getByTestId('approve').click();
  await page.getByTestId('action-gmail_draft').click();
  await expect(page.getByTestId('fill-result')).toContainText('Gmail draft created, not sent', { timeout: 60_000 });
  expect(await flow((f) => f.google.drafts.length)).toBe(1);
  const calls = await flow((f) => f.google.requests.filter((q) => q.url.hostname === 'gmail.googleapis.com').map((q) => `${q.method} ${q.url.pathname}`));
  expect(calls.every((c) => /\/users\/me\/(drafts|profile)$/.test(c))).toBe(true);
  await page.getByTestId('action-mark_applied').click();
  await expect(page.locator('.review-badges')).toContainText('Applied');
  expect(await flow((f) => f.google.drafts.length)).toBe(1);
  const appl = await applicationOf(job.id);
  await expect.poll(() => excel('read')[`RZ-${appl.id}`]?.status, { timeout: 30_000 }).toBe('Applied');
});

test('prepare-only: the posting opens in the user\'s browser; nothing is automated → I submitted it → Applied', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  test.setTimeout(180_000);
  const job = (await queued()).find((i) => i.job.title === 'QA Analyst')!.job;
  await prepareInUi(job);
  await expect(page.getByTestId('actions')).toContainText('opens the posting in your browser');
  const opened = () => app.evaluate(() => (globalThis as Record<string, unknown>)['__opened'] as string[]);
  const before = (await opened()).length;
  await page.getByTestId('action-open_posting').click();
  await expect.poll(async () => (await opened()).slice(before)).toEqual([expect.stringMatching(/^https:\/\/(www\.)?adzuna\.ca\/land\/ad\/4901239901/)]);
  const pagesBefore = await flow((f) => f.pages.length);
  await page.getByTestId('action-mark_applied').click();
  await expect(page.locator('.review-badges')).toContainText('Applied');
  expect(await flow((f) => f.pages.length)).toBe(pagesBefore);
});

test('"Did you submit?": the filled tab closes without a confirmation → the Applications list asks → Yes → Applied', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  test.setTimeout(240_000);
  const job = (await queued()).find((i) => HOOT_OTHERS.includes(i.job.url))?.job;
  expect(job, 'another Hootsuite posting is in the queue').toBeTruthy();
  await prepareInUi(job!);
  await page.getByTestId('approve').click();
  await page.getByTestId('action-fill').click();
  await expect(page.getByTestId('fill-result')).toContainText('Form filled, not submitted', { timeout: 60_000 });
  await flow(async (f) => {
    await f.pages.at(-1)!.close();
  });
  await nav('Applications').click();
  const prompt = page.getByTestId('pending-confirmations');
  await expect(prompt).toContainText(`Did you submit your application for ${job!.title} at Hootsuite?`, { timeout: 30_000 });
  await prompt.getByRole('button', { name: /^Yes, I submitted/ }).click();
  await expect(prompt).toHaveCount(0);
  await expect(page.getByTestId('group-Applied')).toContainText(job!.title);
  expect(server.submitClicks().filter((e) => e.path.includes(strip(job!.url).replace(/^[^/]+/, '')))).toEqual([]);
});

test('tracker read-back (§3.4): Interview set in Tracker.xlsx shows in the Applications list after the next search', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  test.setTimeout(120_000);
  const job = (await queued().then(() => page.evaluate(() => window.rozgar.applications.list({ statuses: ['Applied'] })))).find((i) => i.jobUrl === HOOT_DEV)!;
  excel('setStatus', { id: job.application.trackerRowId!, status: 'Interview' });
  await nav('Review').click();
  await page.getByRole('button', { name: 'Run discovery now' }).click();
  await expect.poll(async () => (await page.evaluate(() => window.rozgar.discovery.status())).state, { timeout: 60_000 }).toBe('idle');
  await expect
    .poll(async () => (await page.evaluate(() => window.rozgar.applications.list({ statuses: ['Interview'] }))).map((i) => i.application.id), { timeout: 30_000 })
    .toEqual([job.application.id]);
  await nav('Applications').click();
  await expect(page.getByTestId('group-Interview')).toContainText(job.jobTitle);
  await checkBothThemes('applications after read-back', 'm3-5-applications');
});

test('wipe from Settings: typed WIPE + confirm → data gone; the next start is a fresh profile on the setup', async () => {
  test.setTimeout(150_000);
  await nav('Settings').click();
  await page.getByRole('tab', { name: 'Your data' }).click();
  await page.getByLabel('Type WIPE to confirm').fill('WIPE');
  await page.getByRole('button', { name: 'Delete everything…' }).click();
  await expect(page.getByTestId('wipe-done')).toContainText('Rozgar deleted your data on this computer and is restarting', { timeout: 60_000 });
  await expect.poll(() => app.evaluate(() => (globalThis as Record<string, unknown>)['__exits'] as number)).toBe(1);
  expect(existsSync(join(userData, 'secrets.enc.json'))).toBe(false);
  // The user's own tracker file is theirs: the wipe leaves it.
  expect(existsSync(join(trackerDir, 'Tracker.xlsx'))).toBe(true);

  await app.close();
  await launch();
  await expect(page.getByRole('heading', { level: 2, name: 'Set up Rozgar' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('step-resume')).toBeVisible();
  expect(await page.evaluate(() => window.rozgar.content.list())).toEqual([]);
  expect((await page.evaluate(() => window.rozgar.profile.get())).contact.firstName).toBe('');
  expect((await page.evaluate(() => window.rozgar.applications.list())).length).toBe(0);
});

test('no CSP violations, renderer errors or unexpected requests during the run', async () => {
  expect(cspViolations).toEqual([]);
  expect(consoleErrors.filter((e) => !/Download the React DevTools/.test(e))).toEqual([]);
  expect(await flow((f) => f.unknown)).toEqual([]);
});
