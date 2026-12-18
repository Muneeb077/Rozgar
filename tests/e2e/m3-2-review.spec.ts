/**
 * M3-2 acceptance through the real (unpackaged) app, driven in the renderer:
 *
 *   review queue → Prepare (mock LLM, real TeX + ATS check) → the resume diff is visible → Fill is
 *   refused before approval (UI disabled, and main refuses the IPC call) → approve version 1 → edit the
 *   cover-letter body → save → "Approval cleared" (version 2) → approve → Fill the mock Greenhouse form
 *   (Rozgar never submits) → the scripted user clicks Submit → "Applied" on the screen.
 *
 * Email variant: Prepare → approve → Create Gmail draft (fake Google) → exactly one draft, nothing
 * sent → "I submitted it" → Applied. Plus the AI request preview, axe (incl. contrast) in light and
 * dark at 1024×700, keyboard approval, screenshots for docs/loop/M3/screens/, and no CSP violation.
 *
 * Nothing reaches the internet: the M2 flow seams answer HTTP from fixtures / the fake Google, script
 * the AI and route the Rozgar browser to the local mock ATS; the net guard records anything else.
 * Touch ID, dialogs and `shell.openExternal` are stubbed in main first; `--use-mock-keychain` keeps the
 * login keychain untouched (no `rozgar Safe Storage` item is created).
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
import { FAKE_CLIENT } from '../helpers/fake-google';
import { defaultPages, startAtsMockServer, type AtsMockServer } from '../helpers/ats-mock-server';
import { MOCK_KEYCHAIN } from './launch-args';

test.describe.configure({ mode: 'serial' });

const appRoot = join(import.meta.dirname, '..', '..');
const SCREENS_DIR = join(appRoot, 'docs', 'loop', 'M3', 'screens');
const HOOTSUITE_DEV = 'https://job-boards.greenhouse.io/hootsuite/jobs/8359647';
const EDIT = 'I also wrote the deployment runbook for our team.';
const strip = (u: string) => u.replace(/^https:\/\//, '');
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

type Flow = { pages: BrowserPage[]; google: { drafts: { mime: string }[]; requests: { url: URL; method: string }[]; browser(u: string): Promise<unknown> }; unknown: string[] };

let dir: string;
let server: AtsMockServer;
let app: ElectronApplication;
let page: Page;
let hasTex = false;
const consoleErrors: string[] = [];

test.beforeAll(async () => {
  test.setTimeout(180_000);
  hasTex = (await detectTexEngine()) !== null;
  dir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-m3-2-'));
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
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => consoleErrors.push(e.message));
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
        const flow = g['__flow'] as { google: { browser(u: string): Promise<unknown> } };
        if (url.startsWith('https://accounts.google.com/')) setTimeout(() => void flow.google.browser(url), 20);
        else (g['__opened'] as string[]).push(url);
        return Promise.resolve();
      };
      BrowserWindow.getAllWindows()[0]?.setContentSize(1024, 700);
    },
    { tex: join(appRoot, 'tests', 'fixtures', 'resume', 'master.tex'), tracker: trackerDir },
  );

  // Setup that other cards' screens own (settings, keys, profile, resume, tracker): through IPC.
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
  expect((await page.evaluate(() => window.rozgar.discovery.runNow())).started).toBe(true);
  await expect.poll(async () => (await page.evaluate(() => window.rozgar.discovery.status())).state, { timeout: 60_000 }).toBe('idle');
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  await server?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const queued = async (): Promise<ReviewItem[]> => (await page.evaluate(() => window.rozgar.jobs.list({ reviewStates: ['queued'], limit: 100 }))).items;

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
  await page.emulateMedia({ colorScheme: theme });
  await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(theme === 'dark');
  // Let colour transitions (--dur) settle before axe computes contrast or a screenshot is taken.
  await page.waitForTimeout(400);
}

async function shot(name: string) {
  // M4-4: doc screenshots only on request (ROZGAR_DOC_SCREENS=1), so a normal run leaves the repo clean.
  if (process.env['ROZGAR_DOC_SCREENS'] !== '1') return;
  mkdirSync(SCREENS_DIR, { recursive: true });
  for (const b of await page.getByRole('button', { name: 'Dismiss message' }).all()) await b.click();
  await page.screenshot({ path: join(SCREENS_DIR, `${name}.png`), animations: 'disabled' });
}

/** Opens the review queue, selects the job and clicks Prepare. */
async function prepareInUi(job: ReviewItem['job']) {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Review' }).click();
  await page.getByRole('button', { name: new RegExp(`^${escape(job.title)} at ${escape(job.companyName)}`) }).first().click();
  await page.getByTestId('job-detail').getByRole('button', { name: 'Prepare application' }).click();
  await expect(page.getByTestId('application-screen')).toBeVisible();
  await expect(page.getByTestId('resume-diff')).toBeVisible({ timeout: 120_000 });
}

const approvalHeadline = () => page.getByTestId('approval-headline');

test('ATS form: prepare → diff → refused before approval → approve → edit letter clears it → approve → fill → user submits → Applied', async () => {
  test.skip(!hasTex, 'needs a TeX engine (pdflatex or tectonic) to build the resume PDF');
  test.setTimeout(240_000);
  const job = (await queued()).find((i) => i.job.url === HOOTSUITE_DEV)!.job;
  await prepareInUi(job);
  await expect(page.getByRole('heading', { level: 2, name: 'Review and approve' })).toBeVisible();
  await expect(page.getByTestId('review-role')).toContainText('at Hootsuite');

  // The diff: word tags in the gutter, and the ATS checks.
  const diff = page.getByTestId('resume-diff');
  await expect(diff.locator('.ledger-tag').first()).toBeVisible();
  const tags = await diff.locator('.ledger-tag').allTextContents();
  expect(tags.some((t) => /^(Kept|Reworded|Reverted|Added|Left out|Moved)$/.test(t))).toBe(true);
  await expect(page.getByTestId('ats-report')).toContainText('ATS check passed');

  // Before approval: the UI disables Fill and main refuses the call.
  await expect(approvalHeadline()).toHaveText(/^Not approved yet \(version 1\)/);
  await expect(page.getByTestId('action-fill')).toBeDisabled();
  await expect(page.getByTestId('actions')).toContainText('never clicks Submit');
  const pagesBefore = await app.evaluate(() => {
    const f = (globalThis as unknown as { __flow: Flow }).__flow;
    return f.pages.length;
  });
  const refused = await page.evaluate((id) => window.rozgar.applications.fill({ jobId: id }).then(() => 'filled', (e: Error) => e.message), job.id);
  expect(refused).toMatch(/Review and approve this application first/);
  expect(await app.evaluate(() => {
    const f = (globalThis as unknown as { __flow: Flow }).__flow;
    return f.pages.length;
  })).toBe(pagesBefore);

  await setTheme('light');
  await axe('review, resume tab, light');
  await shot('m3-2-review-resume-light');

  // Keyboard: approve with Enter.
  await page.getByTestId('approve').focus();
  await page.keyboard.press('Enter');
  await expect(approvalHeadline()).toHaveText(/^Approved \(version 1\)/);
  await expect(page.getByTestId('action-fill')).toBeEnabled();

  // Edit the cover-letter body: unsaved → Fill disabled; saved → version 2, approval cleared.
  await page.getByRole('tab', { name: /Cover letter/ }).click();
  await expect(page.getByTestId('letter-salutation')).toContainText('Dear Hootsuite Hiring Team,');
  await expect(page.getByTestId('letter-body').locator('.sentence').first()).toBeVisible();
  await page.getByTestId('letter-body').locator('.sentence').first().focus();
  await expect(page.getByTestId('letter-body').locator('.sentence-tip').first()).toBeVisible();
  await setTheme('dark');
  await axe('review, letter tab, dark');
  await shot('m3-2-review-letter-dark');
  await setTheme('light');

  await page.getByTestId('edit-letter').click();
  const editor = page.getByTestId('letter-editor');
  await editor.fill(`${await editor.inputValue()}\n\n${EDIT}`);
  await expect(page.getByTestId('unsaved')).toBeVisible();
  await expect(page.getByTestId('action-fill')).toBeDisabled();
  await page.getByTestId('save-draft').click();
  await expect(approvalHeadline()).toHaveText(/^Approval cleared: version 2 changed after you approved/);
  await expect(page.getByTestId('action-fill')).toBeDisabled();
  const v2 = await page.evaluate(() => window.rozgar.applications.list());
  const appId = v2.find((i) => i.application.jobId === job.id)!.application.id;
  const stored = await page.evaluate((id) => window.rozgar.applications.get({ applicationId: id }), appId);
  expect(stored.application).toMatchObject({ revision: 2, approvedRevision: null });
  expect(stored.coverLetter).toContain(EDIT);
  expect(stored.letterSentences).toEqual([]);
  expect(await page.evaluate((id) => window.rozgar.applications.fill({ jobId: id }).then(() => 'filled', (e: Error) => e.message), job.id)).toMatch(
    /Review and approve this application first/,
  );
  await setTheme('dark');
  await shot('m3-2-approval-cleared-dark');
  await setTheme('light');

  await page.getByTestId('approve').click();
  await expect(approvalHeadline()).toHaveText(/^Approved \(version 2\)/);
  await page.getByTestId('action-fill').click();
  await expect(page.getByTestId('fill-result')).toContainText('Form filled, not submitted', { timeout: 60_000 });
  await expect(page.getByTestId('fill-result')).toContainText('click Submit yourself');

  // Rozgar filled but did not submit.
  const form = await app.evaluate(async () => {
    const f = (globalThis as unknown as { __flow: Flow }).__flow;
    const p = f.pages.at(-1)!;
    const m = await p.evaluate(() => (globalThis as unknown as { __atsMock?: { submitClicks: unknown[]; submits: number } }).__atsMock);
    return { url: p.url(), first: await p.locator('#first_name').inputValue(), submits: m ? m.submitClicks.length + m.submits : -1 };
  });
  expect(form).toEqual({ url: HOOTSUITE_DEV, first: 'Jordan', submits: 0 });
  expect(server.posts).toEqual([]);
  await shot('m3-2-filled-light');

  // The user submits in the Rozgar browser; the screen shows Applied.
  await app.evaluate(async () => {
    const f = (globalThis as unknown as { __flow: Flow }).__flow;
    await f.pages.at(-1)!.click('#application-form button[type="submit"]');
  });
  await expect(page.locator('.review-badges')).toContainText('Applied', { timeout: 30_000 });
  expect(server.posts).toHaveLength(1);
  await expect(page.getByTestId('action-mark_applied')).toBeDisabled();

  expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
});

test('AI transparency: the preview shows the redacted request and sends nothing', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  await page.getByTestId('open-ai-preview').click();
  const dlg = page.getByTestId('ai-preview');
  await expect(dlg).toContainText('runs locally');
  await expect(page.getByTestId('preview-trusted')).not.toBeEmpty();
  expect(await page.getByTestId('preview-trusted').textContent()).not.toContain('jordan.testperson@example.com');
  await page.getByLabel('Task').selectOption('cover_letter');
  await expect(page.getByTestId('preview-trusted')).not.toBeEmpty();
  await page.keyboard.press('Escape');
  await expect(dlg).toBeHidden();
});

test('email: prepare → approve → Create Gmail draft (one draft, never sent) → I submitted it → Applied', async () => {
  test.skip(!hasTex, 'needs a TeX engine');
  test.setTimeout(180_000);
  await page.evaluate((id) => window.rozgar.secrets.set({ name: 'gmail_client_id', value: id }), FAKE_CLIENT.clientId);
  await page.evaluate((secret) => window.rozgar.secrets.set({ name: 'gmail_client_secret', value: secret }), FAKE_CLIENT.clientSecret);
  expect(await page.evaluate(() => window.rozgar.gmail.connect())).toEqual({ connected: true, email: 'jordan.testperson@example.com' });

  const job = (await queued()).find((i) => i.job.applyEmail === 'hiring@northwind.example.ca')!.job;
  await prepareInUi(job);
  await expect(page.getByTestId('action-gmail_draft')).toBeDisabled();
  await expect(page.getByTestId('actions')).toContainText('never sends it');
  await page.getByTestId('approve').click();
  await expect(approvalHeadline()).toHaveText(/^Approved \(version 1\)/);
  expect(await app.evaluate(() => {
    const f = (globalThis as unknown as { __flow: Flow }).__flow;
    return f.google.drafts.length;
  })).toBe(0);
  await page.getByTestId('action-gmail_draft').click();
  await expect(page.getByTestId('fill-result')).toContainText('Gmail draft created, not sent', { timeout: 60_000 });
  expect(await app.evaluate(() => {
    const f = (globalThis as unknown as { __flow: Flow }).__flow;
    return f.google.drafts.length;
  })).toBe(1);
  const gmailCalls = await app.evaluate(() => {
    const f = (globalThis as unknown as { __flow: Flow }).__flow;
    return f.google.requests.filter((q) => q.url.hostname === 'gmail.googleapis.com').map((q) => `${q.method} ${q.url.pathname}`);
  });
  expect(gmailCalls.every((c) => /\/users\/me\/(drafts|profile)$/.test(c))).toBe(true);

  await page.getByTestId('action-mark_applied').click();
  await expect(page.locator('.review-badges')).toContainText('Applied');
  expect(await app.evaluate(() => {
    const f = (globalThis as unknown as { __flow: Flow }).__flow;
    return f.google.drafts.length;
  })).toBe(1);
  expect(await app.evaluate(() => {
    const f = (globalThis as unknown as { __flow: Flow }).__flow;
    return f.unknown;
  })).toEqual([]);
  expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
  expect(consoleErrors.filter((e) => !/Download the React DevTools/.test(e))).toEqual([]);
});

