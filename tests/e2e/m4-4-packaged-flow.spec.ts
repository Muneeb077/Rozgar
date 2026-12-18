/**
 * M4-4: the packaged discovery → prepare → approve → fill session, against mocks only.
 *
 * Opt-in. Run it through the release script, which verifies `release/SHA256SUMS`, installs Rozgar
 * from the `.dmg` into a private temp dir (attach read-only without Finder, `ditto`, detach), checks
 * the signature, makes the test-only unfused copy and runs this spec:
 *
 *   npm run dist:mac && node scripts/release/make-test-build.mjs
 *
 * Two builds, both from the same `.dmg`:
 * - **The installed build** (`ROZGAR_INSTALLED_APP`, fused, exactly as shipped). A fused build cannot
 *   be driven (no `--inspect`, CDP refused) and refuses the net guard's switches, so it is spawned as a
 *   plain process and observed from outside (log, files, `lsof`): here it is checked to ignore the e2e
 *   seams (`ROZGAR_E2E_SEAMS` set, a seams module that would write a marker file). B4-B01: the shipped
 *   main bundle does not contain the seams loader at all (`__ROZGAR_E2E__` compiles it out).
 * - **The test build** (`ROZGAR_TEST_BUILD_EXE`), made by `scripts/release/make-test-build.mjs`: a copy
 *   of the installed `Rozgar.app` whose archive has the installed bytes except `out/`, which is the e2e
 *   bundle of the same sources (checked below), the main executable renamed to `Electron` (so
 *   `app.isPackaged` is false: Electron decides it by the executable's name) and only the
 *   `EnableNodeCliInspectArguments` fuse turned on (Playwright
 *   needs `--inspect`); every other fuse as shipped, re-signed ad hoc with the hardened runtime. It
 *   lives only in the temp dir, never in `release/`. It runs through the normal net guard (proxy,
 *   host-resolver rules, Node preload) with the same seams as the unpackaged M3-5 flows: fixture job
 *   boards and Adzuna, the scripted test AI, a stand-in Ollama for the model list, and the Rozgar
 *   browser (system Chrome, headless) routed to the local mock ATS form.
 *
 * The flow, through the UI of the test build: first-run setup (import a fixture `.tex`, details, AI,
 * tracker folder, Adzuna keys, first search, Finish setup → `onboarding.finishedAt`, B4-01) → review
 * queue → prepare → approve → fill (stops before Submit; the spec asserts no submit click and no POST
 * ever reaches the mock form) → the filled tab is closed without a confirmation → "Did you submit?" →
 * Yes → Applied, and the `RZ-<id>` row in Tracker.xlsx. Rozgar never clicks Submit and neither does
 * this spec.
 *
 * Touch ID, native dialogs, `shell.openExternal`, `app.relaunch` / `app.exit` are stubbed in main;
 * the test build runs with `--use-mock-keychain` (allowed because it is not packaged), and the
 * `rozgar Safe Storage` keychain item is deleted before and after anyway. No screen capture.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import type { Page as BrowserPage } from 'playwright-core';
import { FuseV1Options, getCurrentFuseWire } from '@electron/fuses';
import { electron, expect, test, type ElectronApplication, type Page } from './net-guard';
import type { ReviewItem } from '../../src/shared/contracts';
import { detectTexEngine } from '../../src/main/resume/compiler';
import { defaultPages, startAtsMockServer, type AtsMockServer } from '../helpers/ats-mock-server';
import { MOCK_KEYCHAIN } from './launch-args';
import { SETUP_STORAGE_KEY } from './first-run';
import { appCodeDigest, bundleOf, deleteKeychainItem, foreignSockets, processesMatching, readAppLog, waitFor } from './helpers/packaged';
import { excel } from './m3-testerA-harness';
// @ts-expect-error -- plain .mjs release script without type declarations
import { listAsar as listAsarUntyped, readAsarFile as readAsarFileUntyped } from '../../scripts/release/asar.mjs';
// @ts-expect-error -- plain .mjs release script without type declarations
import { e2eMarkersIn as e2eMarkersInUntyped, shippedAppProblems as shippedAppProblemsUntyped } from '../../scripts/release/dist-mac.mjs';

const listAsar = listAsarUntyped as (asar: string) => { path: string; size: number; unpacked: boolean }[];
const readAsarFile = readAsarFileUntyped as (asar: string, entry: string) => Buffer;
const e2eMarkersIn = e2eMarkersInUntyped as (text: string) => string[];
const shippedAppProblems = shippedAppProblemsUntyped as (app: string) => string[];

test.describe.configure({ mode: 'serial' });

const exe = process.env['ROZGAR_TEST_BUILD_EXE'] ?? '';
const installed = process.env['ROZGAR_INSTALLED_APP'] ?? '';
const appRoot = join(import.meta.dirname, '..', '..');
const HOOT_DEV = 'https://job-boards.greenhouse.io/hootsuite/jobs/8359647';
const HOOT_OTHERS = ['https://job-boards.greenhouse.io/hootsuite/jobs/8360176', 'https://job-boards.greenhouse.io/hootsuite/jobs/8352887'];
const GEOTAB = 'https://job-boards.greenhouse.io/geotab/jobs/5422219008';
const strip = (u: string) => u.replace(/^https:\/\//, '');
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** `FuseState.ENABLE` (ASCII '1'). */
const FUSE_ENABLED = 49;

type Flow = { pages: BrowserPage[]; unknown: string[]; blocked: string[] };

let dir = '';
let userData = '';
let trackerDir = '';
let server: AtsMockServer;
let ollama: Server;
let ollamaUrl = '';
let app: ElectronApplication;
let page: Page;
let hasTex = false;
const consoleErrors: string[] = [];
const cspViolations: string[] = [];

const flow = <T>(fn: (f: Flow) => T | Promise<T>): Promise<T> => app.evaluate<T>(`(${fn.toString()})(globalThis.__flow)`);
const nav = (name: string) => page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: new RegExp(`^${name}`) });
const pane = () => page.getByTestId('setup-pane');
const queued = async (): Promise<ReviewItem[]> => (await page.evaluate(() => window.rozgar.jobs.list({ reviewStates: ['queued'], limit: 100 }))).items;
const submits = () => server.submitClicks().length + server.posts.length;

async function seamsModule(): Promise<string> {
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
  return join(dir, 'seams', 'seams.mjs');
}

async function launch(seams: string): Promise<void> {
  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  env['ROZGAR_E2E_SEAMS'] = seams;
  env['ROZGAR_E2E_FIXTURES'] = join(appRoot, 'tests', 'fixtures');
  env['ROZGAR_E2E_ATS_ORIGIN'] = server.origin;
  // No app path argument: the bundle loads its own Contents/Resources/app.asar.
  app = await electron.launch({ executablePath: exe, args: [`--user-data-dir=${userData}`, MOCK_KEYCHAIN], cwd: dir, env });
  page = await app.firstWindow();
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => consoleErrors.push(e.message));
  await page.waitForLoadState('domcontentloaded');
  await page.exposeFunction('__reportCsp', (v: string) => cspViolations.push(v)).catch(() => undefined);
  const install = () =>
    document.addEventListener('securitypolicyviolation', (e) => (window as unknown as { __reportCsp(v: string): void }).__reportCsp(`${e.violatedDirective} ${e.blockedURI}`));
  await page.addInitScript(install);
  await page.evaluate(install);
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
        (g['__opened'] as string[]).push(url);
        return Promise.resolve();
      };
      electronApp.relaunch = () => undefined;
      electronApp.exit = () => {
        g['__exits'] = (g['__exits'] as number) + 1;
      };
      BrowserWindow.getAllWindows()[0]?.setContentSize(1024, 700);
    },
    { tex: join(appRoot, 'tests', 'fixtures', 'resume', 'master.tex'), tracker: trackerDir },
  );
}

async function addSecret(scope: ReturnType<Page['getByTestId']>, label: string, value: string) {
  await scope.getByRole('button', { name: `Add ${label}` }).click();
  const input = scope.getByLabel(label, { exact: true });
  await input.fill(value);
  await input.press('Enter');
  await expect(scope.getByRole('button', { name: `Replace ${label}` })).toBeVisible();
}

test.describe('M4-4: packaged flow (test build made from the installed .dmg)', () => {
  test.skip(!exe, 'set ROZGAR_TEST_BUILD_EXE (node scripts/release/make-test-build.mjs)');

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    deleteKeychainItem();
    hasTex = (await detectTexEngine()) !== null;
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'rozgar-e2e-m4-4-')));
    userData = join(dir, 'userData');
    trackerDir = join(dir, 'tracker');
    mkdirSync(trackerDir);
    const pages = { ...defaultPages() };
    for (const u of [HOOT_DEV, ...HOOT_OTHERS]) {
      pages[strip(u)] = 'greenhouse-hootsuite.html';
      pages[`${strip(u)}/confirmation`] = 'greenhouse-confirmation.html';
    }
    pages[strip(GEOTAB)] = 'greenhouse-geotab.html';
    pages[`${strip(GEOTAB)}/confirmation`] = 'greenhouse-confirmation.html';
    server = await startAtsMockServer(pages);
    // A stand-in for Ollama on this computer: only the model list (the flow uses the test AI).
    ollama = createServer((req, res) => {
      if (req.url === '/api/tags') res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ models: [{ name: 'llama3.1:8b' }] }));
      else res.writeHead(404).end();
    });
    await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', r));
    ollamaUrl = `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`;
    await launch(await seamsModule());
  });

  test.afterAll(async () => {
    await app?.close().catch(() => undefined);
    await server?.close();
    await new Promise((r) => (ollama ? ollama.close(r) : r(undefined)));
    if (dir) rmSync(dir, { recursive: true, force: true });
    deleteKeychainItem();
  });

  test('the test build: installed archive bytes except the e2e bundle (B4-B01), from its own bundle, outside release/', async () => {
    const bundle = bundleOf(exe);
    expect(exe).toMatch(/\/Rozgar\.app\/Contents\/MacOS\/Electron$/);
    expect(bundle.startsWith(join(appRoot, 'release'))).toBe(false);
    const where = await app.evaluate(({ app: a }) => ({ appPath: a.getAppPath(), exec: process.execPath, packaged: a.isPackaged, resources: process.resourcesPath }));
    expect(where).toEqual({ appPath: join(bundle, 'Contents', 'Resources', 'app.asar'), exec: exe, packaged: false, resources: join(bundle, 'Contents', 'Resources') });
    // B4-B01: the shipped bundle has no seams code (compiled out), so the test build carries the e2e
    // bundle of the same sources; every other file of the archive and the unpacked `.node` are the
    // installed bytes.
    const testAsar = join(bundle, 'Contents', 'Resources', 'app.asar');
    const outMain = (asar: string) => listAsar(asar).filter((e) => /^out\/main\/.*\.js$/.test(e.path));
    expect(outMain(testAsar).some((e) => e2eMarkersIn(readAsarFile(testAsar, e.path).toString('utf8')).length > 0)).toBe(true);
    if (installed) {
      expect(shippedAppProblems(installed)).toEqual([]);
      expect(shippedAppProblems(bundle).filter((p) => !/e2e code in the shipped bundle/.test(p))).toEqual([]);
      const installedAsar = join(installed, 'Contents', 'Resources', 'app.asar');
      const rest = (asar: string) =>
        listAsar(asar)
          .filter((e) => !e.path.startsWith('out/'))
          .map((e) => ({ path: e.path, unpacked: e.unpacked, sha: createHash('sha256').update(readAsarFile(asar, e.path)).digest('hex') }))
          .sort((a, b) => a.path.localeCompare(b.path));
      expect(rest(testAsar)).toEqual(rest(installedAsar));
      expect(appCodeDigest(bundle).unpacked).toEqual(appCodeDigest(installed).unpacked);
    }
    // Only the inspect fuse differs from the shipped build.
    const wire = await getCurrentFuseWire(bundle);
    const on = (o: FuseV1Options) => (wire[o] as number | undefined) === FUSE_ENABLED;
    expect(on(FuseV1Options.EnableNodeCliInspectArguments)).toBe(true);
    expect(on(FuseV1Options.RunAsNode)).toBe(false);
    expect(on(FuseV1Options.EnableNodeOptionsEnvironmentVariable)).toBe(false);
    expect(on(FuseV1Options.EnableEmbeddedAsarIntegrityValidation)).toBe(true);
    expect(on(FuseV1Options.OnlyLoadAppFromAsar)).toBe(true);
    expect(on(FuseV1Options.EnableCookieEncryption)).toBe(true);
    // The renderer is the packaged one, served from app://.
    expect(page.url()).toMatch(/^app:\/\/rozgar\//);
    const log = readAppLog(userData);
    expect(log).toContain('"msg":"e2e seams loaded (unpackaged test run)"');
    expect(log).toContain('"msg":"database opened","migrations":"applied"');
    // release/ never holds an app bundle or the test build.
    const rel = join(appRoot, 'release');
    if (existsSync(rel)) expect(readdirSync(rel).filter((n) => /\.app$|Electron|test-build/i.test(n))).toEqual([]);
  });

  test('first-run setup through the UI: import the fixture .tex → details → AI → tracker → Adzuna → first search → Finish (B4-01)', async () => {
    test.setTimeout(240_000);
    await expect(page.getByRole('heading', { level: 2, name: 'Set up Rozgar' })).toBeVisible();
    expect(await page.evaluate(() => window.rozgar.content.list())).toEqual([]);
    expect((await page.evaluate(() => window.rozgar.settings.get())).settings.onboarding).toEqual({ finishedAt: null });

    // Fixture setup no step owns: which sources to poll, no background schedule, the stand-in Ollama.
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

    // 1. Master resume (main's file dialog is stubbed to the fixture .tex).
    await pane().getByRole('button', { name: 'Import master resume…' }).click();
    await expect(page.getByTestId('setup-import-result')).toContainText('Master resume:');
    await expect(page.getByTestId('resume-done')).toContainText('from your resume are in your content pool');
    await page.getByTestId('setup-next').click();

    // 2. Details.
    await expect(page.getByTestId('step-profile')).toBeVisible();
    await pane().getByLabel('First name').fill('Jordan');
    await pane().getByLabel('Last name').fill('Testperson');
    await pane().getByLabel('Email').fill('jordan.testperson@example.com');
    await pane().getByLabel('Phone').fill('+1 416 555 0100');
    await pane().getByLabel('City').fill('Toronto');
    await pane().getByLabel('Province or territory').selectOption('ON');
    await pane().getByLabel('Status in Canada').selectOption('citizen');
    await pane().getByLabel('Do you need visa sponsorship?').selectOption('no');
    await pane().getByRole('button', { name: 'Save details' }).click();
    await expect(page.getByTestId('setup-step-profile')).toHaveAttribute('data-state', 'done');
    await page.getByTestId('setup-next').click();

    // 3. AI on this computer (the stand-in lists a model; the flow then runs on the scripted test AI).
    await expect(page.getByTestId('ollama-status')).toContainText('Ollama is running');
    await pane().getByRole('button', { name: 'Use Ollama' }).click();
    await expect(page.getByTestId('ai-done')).toBeVisible();
    const ai = (await page.evaluate(() => window.rozgar.settings.get())).settings.ai;
    await page.evaluate((a) => window.rozgar.settings.set({ ai: { ...a, providerByTask: { score: 'mock', tailor: 'mock', cover_letter: 'mock', answer: 'mock' } } }), ai);
    await page.getByTestId('setup-next').click();

    // 4. Tracker folder (the folder dialog is stubbed): the packaged tracker worker writes Tracker.xlsx.
    await expect(page.getByTestId('step-tracker')).toBeVisible();
    await pane().getByRole('button', { name: 'Choose folder…' }).click();
    await expect(page.getByTestId('tracker-done')).toContainText(trackerDir);
    await expect.poll(() => existsSync(join(trackerDir, 'Tracker.xlsx')), { timeout: 30_000 }).toBe(true);
    await page.getByTestId('setup-next').click();

    // 5. Adzuna keys (fixture values; the fake transport answers Adzuna). Gmail is left for later.
    const extras = page.getByTestId('step-extras');
    await expect(extras).toBeVisible();
    await addSecret(extras, 'Adzuna App ID', 'e2e-app-id');
    await addSecret(extras, 'Adzuna App key', 'e2e-app-key-000');
    await extras.getByRole('button', { name: 'Turn on Adzuna' }).click();
    await expect(page.getByTestId('adzuna-on')).toContainText('Adzuna is on.');
    await page.getByTestId('setup-next').click();

    // 6. First discovery run (§3.1) from the fixtures, then Finish.
    await expect(page.getByTestId('step-discovery')).toBeVisible();
    await pane().getByRole('button', { name: 'Find jobs now' }).click();
    await expect(page.getByTestId('discovery-done')).toContainText('new', { timeout: 90_000 });
    expect((await queued()).length).toBeGreaterThan(2);
    await page.getByTestId('setup-finish').click();
    await expect(page.getByRole('heading', { level: 2, name: 'Review queue' })).toBeVisible();
    await expect(page.getByTestId('job-table')).toBeVisible();
    expect(JSON.parse((await page.evaluate((k) => localStorage.getItem(k), SETUP_STORAGE_KEY))!)).toMatchObject({ finished: true });
    // B4-01: main knows the setup is finished.
    await expect.poll(async () => (await page.evaluate(() => window.rozgar.settings.get())).settings.onboarding.finishedAt, { timeout: 10_000 }).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(readAppLog(userData)).toContain('"msg":"first-run setup finished"');
    expect(await flow((f) => f.unknown)).toEqual([]);
  });

  test('assisted apply: queue → prepare → approve → fill (never submits) → "Did you submit?" → Yes → Applied + Tracker.xlsx row', async () => {
    test.skip(!hasTex, 'needs a TeX engine (pdflatex or tectonic) to build the resume PDF');
    test.setTimeout(300_000);
    const job = (await queued()).find((i) => i.job.url === HOOT_DEV)!.job;
    await nav('Review').click();
    await expect(page.getByRole('heading', { level: 2, name: 'Review queue' })).toBeVisible();
    await page.getByRole('button', { name: new RegExp(`^${escape(job.title)} at ${escape(job.companyName)}`) }).first().click();
    await page.getByTestId('job-detail').getByRole('button', { name: 'Prepare application' }).click();
    await expect(page.getByTestId('application-screen')).toBeVisible();
    // Prepare runs the packaged LaTeX path and the packaged pdf.js ATS check.
    await expect(page.getByTestId('resume-diff')).toBeVisible({ timeout: 120_000 });
    await expect(page.getByTestId('ats-report')).toContainText('ATS check passed');

    // Approve the version, then fill.
    await expect(page.getByTestId('approval-headline')).toHaveText(/^Not approved yet \(version 1\)/);
    await expect(page.getByTestId('action-fill')).toBeDisabled();
    await page.getByTestId('approve').click();
    await expect(page.getByTestId('approval-headline')).toHaveText(/^Approved \(version 1\)/);
    await page.getByTestId('action-fill').click();
    await expect(page.getByTestId('fill-result')).toContainText('Form filled, not submitted', { timeout: 60_000 });

    // The form is filled and was never submitted.
    const form = await flow(async (f) => {
      const p = f.pages.at(-1)!;
      const m = await p.evaluate(() => (globalThis as unknown as { __atsMock?: { submitClicks: unknown[]; submits: number } }).__atsMock);
      return { url: p.url(), first: await p.locator('#first_name').inputValue(), email: await p.locator('#email').inputValue(), submits: m ? m.submitClicks.length + m.submits : -1 };
    });
    expect(form).toEqual({ url: HOOT_DEV, first: 'Jordan', email: 'jordan.testperson@example.com', submits: 0 });
    expect(submits()).toBe(0);

    // The user closes the tab without submitting through Rozgar's watch: Rozgar asks.
    await flow(async (f) => {
      await f.pages.at(-1)!.close();
    });
    await nav('Applications').click();
    const prompt = page.getByTestId('pending-confirmations');
    await expect(prompt).toContainText(`Did you submit your application for ${job.title} at Hootsuite?`, { timeout: 30_000 });
    await prompt.getByRole('button', { name: /^Yes, I submitted/ }).click();
    await expect(prompt).toHaveCount(0);
    await expect(page.getByTestId('group-Applied')).toContainText(job.title);

    const appl = (await page.evaluate(() => window.rozgar.applications.list())).find((i) => i.application.jobId === job.id)!.application;
    expect(appl).toMatchObject({ status: 'Applied', trackerRowId: `RZ-${appl.id}` });
    await expect.poll(() => excel(trackerDir, 'read')[`RZ-${appl.id}`]?.status, { timeout: 30_000 }).toBe('Applied');
    // Never a submit: not by Rozgar, not by the spec.
    expect(submits()).toBe(0);
  });

  test('no CSP violations, renderer errors or unexpected requests during the run', async () => {
    expect(cspViolations).toEqual([]);
    expect(consoleErrors.filter((e) => !/Download the React DevTools/.test(e))).toEqual([]);
    expect(await flow((f) => f.unknown)).toEqual([]);
    expect(submits()).toBe(0);
  });
});

test.describe('M4-4: the installed (fused) build ignores the e2e seams', () => {
  test.skip(!installed, 'set ROZGAR_INSTALLED_APP (node scripts/release/make-test-build.mjs)');

  test('ROZGAR_E2E_SEAMS is not loaded by the shipped binary; it starts, connects nowhere and quits on SIGTERM', async () => {
    test.setTimeout(120_000);
    const work = realpathSync(mkdtempSync(join(tmpdir(), 'rozgar-e2e-m4-4-fused-')));
    const ud = join(work, 'userData');
    const marker = join(work, 'seams-loaded');
    // A seams module that only proves it ran.
    const seams = join(work, 'seams.mjs');
    writeFileSync(seams, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'loaded');\nexport function createSeams() { writeFileSync(${JSON.stringify(marker)}, 'created'); return {}; }\n`);
    deleteKeychainItem();
    let proc: ChildProcess | null = null;
    const sockets = new Set<string>();
    let timer: ReturnType<typeof setInterval> | undefined;
    try {
      proc = spawn(join(installed, 'Contents', 'MacOS', 'Rozgar'), [`--user-data-dir=${ud}`], {
        env: { ...process.env, ROZGAR_E2E_SEAMS: seams, ROZGAR_E2E_FIXTURES: join(appRoot, 'tests', 'fixtures') },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      proc.stdout?.on('data', (d: Buffer) => (out += d.toString()));
      proc.stderr?.on('data', (d: Buffer) => (out += d.toString()));
      const exited = new Promise<number | null>((r) => proc!.on('exit', (c) => r(c)));
      timer = setInterval(() => {
        if (proc?.pid && proc.exitCode === null) for (const s of foreignSockets(proc.pid)) sockets.add(s);
      }, 300);
      expect(await waitFor(() => readAppLog(ud).includes('"msg":"renderer loaded"'), 30_000), out).toBe(true);
      await new Promise((r) => setTimeout(r, 2_000));
      const log = readAppLog(ud);
      expect(log).toContain('"msg":"services started"');
      expect(log).toContain('"packaged":true');
      expect(log).not.toMatch(/e2e seams/);
      expect(existsSync(marker)).toBe(false);
      proc.kill('SIGTERM');
      const code = await Promise.race([exited, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 20_000))]);
      expect(code).toBe(0);
      expect(readAppLog(ud)).toContain('"msg":"shutdown complete","signal":"SIGTERM"');
      expect([...sockets]).toEqual([]);
    } finally {
      clearInterval(timer);
      if (proc && proc.exitCode === null) proc.kill('SIGKILL');
      for (const p of processesMatching(installed)) {
        try {
          process.kill(p.pid, 'SIGKILL');
        } catch {
          // Already gone.
        }
      }
      rmSync(work, { recursive: true, force: true });
      deleteKeychainItem();
    }
  });
});
