/**
 * Tester A (M3 round 1): shared launcher for the `m3-testerA-*` specs. Same isolation as the M3-5
 * flows: the app starts through the net guard with `--use-mock-keychain` and a throwaway
 * `--user-data-dir`; the Tester A seams (`tests/integration/m3-testerA/seams.ts`) answer HTTP from
 * fixtures and the fake Google, script the AI and route the Rozgar browser to a local mock ATS. Touch
 * ID, every native dialog, `shell.openExternal`, `app.relaunch` / `app.exit` are stubbed in main
 * before the spec does anything. The window is 1024×700 (the smallest supported size).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import { electron, expect, type ElectronApplication, type Page } from './net-guard';
import type { ReviewItem } from '../../src/shared/contracts';
import { defaultPages, startAtsMockServer, type AtsMockServer } from '../helpers/ats-mock-server';
import { MOCK_KEYCHAIN } from './launch-args';
import { SETUP_STORAGE_KEY } from './first-run';

export const appRoot = join(import.meta.dirname, '..', '..');
export const HOOT_DEV = 'https://job-boards.greenhouse.io/hootsuite/jobs/8359647';
export const HOOT_OTHERS = ['https://job-boards.greenhouse.io/hootsuite/jobs/8360176', 'https://job-boards.greenhouse.io/hootsuite/jobs/8352887'];
export const GEOTAB = 'https://job-boards.greenhouse.io/geotab/jobs/5422219008';
const strip = (u: string) => u.replace(/^https:\/\//, '');
export const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface Harness {
  dir: string;
  userData: string;
  trackerDir: string;
  server: AtsMockServer;
  ollamaUrl: string;
  app: ElectronApplication;
  page: Page;
  consoleErrors: string[];
  launch(): Promise<void>;
  close(): Promise<void>;
}

export async function startHarness(prefix: string): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), `rozgar-e2e-${prefix}-`));
  const userData = join(dir, 'userData');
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
      ssr: join(appRoot, 'tests', 'integration', 'm3-testerA', 'seams.ts'),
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
  const server = await startAtsMockServer(pages);
  const ollama: Server = createServer((req, res) => {
    if (req.url === '/api/tags') res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ models: [{ name: 'llama3.1:8b' }] }));
    else res.writeHead(404).end();
  });
  await new Promise<void>((r) => ollama.listen(0, '127.0.0.1', r));
  const ollamaUrl = `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`;

  const h = {
    dir,
    userData,
    trackerDir,
    server,
    ollamaUrl,
    consoleErrors: [] as string[],
  } as unknown as Harness;

  h.launch = async () => {
    const env = { ...process.env } as Record<string, string>;
    delete env['ELECTRON_RENDERER_URL'];
    env['ROZGAR_E2E_SEAMS'] = join(dir, 'seams', 'seams.mjs');
    env['ROZGAR_E2E_FIXTURES'] = join(appRoot, 'tests', 'fixtures');
    env['ROZGAR_E2E_ATS_ORIGIN'] = server.origin;
    h.app = await electron.launch({ args: [appRoot, `--user-data-dir=${userData}`, MOCK_KEYCHAIN], cwd: appRoot, env });
    h.page = await h.app.firstWindow();
    h.page.on('console', (m) => {
      if (m.type() === 'error') h.consoleErrors.push(m.text());
    });
    h.page.on('pageerror', (e) => h.consoleErrors.push(e.message));
    await h.page.waitForLoadState('domcontentloaded');
    await h.app.evaluate(
      ({ app: electronApp, dialog, shell, systemPreferences, BrowserWindow }, paths) => {
        const g = globalThis as Record<string, unknown>;
        g['__opened'] = [];
        g['__messages'] = [];
        g['__exits'] = 0;
        g['__touchId'] = 0;
        g['__touchIdFail'] = false;
        g['__saveDialogs'] = 0;
        g['__openDialogCancel'] = false;
        const sp = systemPreferences as unknown as Record<string, unknown>;
        sp['canPromptTouchID'] = () => true;
        sp['promptTouchID'] = () => {
          g['__touchId'] = (g['__touchId'] as number) + 1;
          return g['__touchIdFail'] === true ? Promise.reject(new Error('Touch ID cancelled by the user')) : Promise.resolve();
        };
        // `__openPaths` (a list set by the spec) answers the next dialogs first; then the defaults.
        dialog.showOpenDialog = ((_w: unknown, o: Electron.OpenDialogOptions) => {
          const queued = g['__openPaths'] as string[] | undefined;
          const next = queued && queued.length > 0 ? queued.shift()! : null;
          return Promise.resolve(
            g['__openDialogCancel'] === true
              ? { canceled: true, filePaths: [] }
              : { canceled: false, filePaths: [next ?? (o.properties?.includes('openDirectory') ? paths.tracker : paths.tex)] },
          );
        }) as typeof dialog.showOpenDialog;
        dialog.showSaveDialog = ((_w: unknown, o: Electron.SaveDialogOptions) => {
          g['__saveDialogs'] = (g['__saveDialogs'] as number) + 1;
          const name = String(o?.defaultPath ?? 'rozgar-export.zip').split(/[\\/]/).pop();
          return Promise.resolve({ canceled: false, filePath: `${paths.exportDir}/${name}` });
        }) as typeof dialog.showSaveDialog;
        dialog.showMessageBox = ((...args: unknown[]) => {
          const opts = (args.length > 1 ? args[1] : args[0]) as Electron.MessageBoxOptions;
          (g['__messages'] as string[]).push(String(opts.message));
          return Promise.resolve({ response: Number(g['__messageResponse'] ?? 0), checkboxChecked: false });
        });
        shell.openExternal = (url: string) => {
          const flow = g['__flow'] as { google: { browser(u: string): Promise<unknown> } } | undefined;
          if (url.startsWith('https://accounts.google.com/') && flow) setTimeout(() => void flow.google.browser(url), 20);
          else (g['__opened'] as string[]).push(url);
          return Promise.resolve();
        };
        electronApp.relaunch = () => undefined;
        electronApp.exit = () => {
          g['__exits'] = (g['__exits'] as number) + 1;
        };
        BrowserWindow.getAllWindows()[0]?.setContentSize(1024, 700);
      },
      { tex: join(appRoot, 'tests', 'fixtures', 'resume', 'master.tex'), tracker: trackerDir, exportDir: dir },
    );
  };
  h.close = async () => {
    await h.app?.close().catch(() => undefined);
    await server.close();
    await new Promise((r) => ollama.close(r));
    rmSync(dir, { recursive: true, force: true });
  };
  await h.launch();
  return h;
}

/** Marks the setup finished in the renderer and reloads (the app then opens on the review queue). */
export async function finishSetup(page: Page): Promise<void> {
  await page.evaluate((key) => localStorage.setItem(key, JSON.stringify({ current: 'discovery', skipped: [], completed: [], finished: true })), SETUP_STORAGE_KEY);
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await page.getByRole('heading', { level: 2, name: 'Review queue' }).waitFor();
}

/** Fixture setup through IPC (sources, test AI, profile, resume, tracker): what the M3-5 setup does in the UI. */
export async function seedThroughIpc(h: Harness, opts: { resume?: boolean; tracker?: boolean; discover?: boolean } = {}): Promise<void> {
  const { page } = h;
  const cur = (await page.evaluate(() => window.rozgar.settings.get())).settings;
  await page.evaluate(
    ({ cur, ollamaUrl }) =>
      window.rozgar.settings.set({
        discovery: {
          ...cur.discovery,
          scheduleTimes: [],
          companyCooldownDays: 0,
          sources: { greenhouse: { enabled: true }, lever: { enabled: false }, ashby: { enabled: false }, adzuna: { enabled: true }, jooble: { enabled: false }, jobbank: { enabled: false }, smartrecruiters: { enabled: false }, workable: { enabled: false }, recruitee: { enabled: false }, workday: { enabled: false } },
          searches: [{ label: 'Dev', keywords: ['developer'], roleFamily: 'tech', provinces: ['ON'], remoteCanadaOk: false }],
        },
        ai: { ...cur.ai, localOnly: false, ollama: { baseUrl: ollamaUrl, model: '' }, providerByTask: { score: 'mock', tailor: 'mock', cover_letter: 'mock', answer: 'mock' } },
      }),
    { cur, ollamaUrl: h.ollamaUrl },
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
  if (opts.resume !== false) expect(await page.evaluate(() => window.rozgar.content.importTex())).not.toBeNull();
  if (opts.tracker !== false) expect(await page.evaluate(() => window.rozgar.settings.chooseTrackerFolder())).toEqual({ folder: h.trackerDir });
  if (opts.discover) await discover(h);
}

export async function discover(h: Harness): Promise<void> {
  const r = await h.page.evaluate(() => window.rozgar.discovery.runNow());
  expect(r.started).toBe(true);
  await expect.poll(async () => (await h.page.evaluate(() => window.rozgar.discovery.status())).state, { timeout: 90_000 }).toBe('idle');
}

export const queued = async (page: Page): Promise<ReviewItem[]> =>
  (await page.evaluate(() => window.rozgar.jobs.list({ reviewStates: ['queued'], limit: 100, languages: ['en', 'unknown', 'fr'] }))).items;

export const nav = (page: Page, name: string) => page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: new RegExp(`^${name}`) });

/** Runs `fn` in main with the seams' `__flow`. */
export const flow = <T>(app: ElectronApplication, fn: (f: Record<string, unknown>) => T | Promise<T>): Promise<T> => app.evaluate<T>(`(${fn.toString()})(globalThis.__flow)`);

export const mainGlobal = <T>(app: ElectronApplication, key: string): Promise<T> => app.evaluate((_e, k) => (globalThis as Record<string, unknown>)[k] as T, key);
export const setMainGlobal = (app: ElectronApplication, key: string, value: unknown): Promise<void> =>
  app.evaluate((_e, [k, v]) => {
    (globalThis as Record<string, unknown>)[k] = v;
  }, [key, value] as const);

/** Opens the review queue, selects the job and clicks Prepare. */
export async function prepareInUi(page: Page, job: ReviewItem['job'], waitForDiff = true): Promise<void> {
  await nav(page, 'Review').click();
  await expect(page.getByRole('heading', { level: 2, name: 'Review queue' })).toBeVisible();
  await page.getByRole('button', { name: new RegExp(`^${escapeRe(job.title)} at ${escapeRe(job.companyName)}`) }).first().click();
  await page.getByTestId('job-detail').getByRole('button', { name: 'Prepare application' }).click();
  await expect(page.getByTestId('application-screen')).toBeVisible();
  if (waitForDiff) await expect(page.getByTestId('resume-diff')).toBeVisible({ timeout: 120_000 });
}

/** Tracker.xlsx read / edited with ExcelJS in a separate Node process. */
export function excel(trackerDir: string, op: 'read' | 'setStatus', arg: { id?: string; status?: string } = {}): Record<string, { status: string }> {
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
    const rid = String(row.values[col('Rozgar ID')] ?? '');
    if (op === 'setStatus' && rid === id) row.getCell(col('Status')).value = status;
    if (rid) out[rid] = { status: String(row.getCell(col('Status')).value ?? '') };
  });
  if (op === 'setStatus') await wb.xlsx.writeFile(file);
  process.stdout.write(JSON.stringify(out));
})();`;
  const stdout = execFileSync(process.execPath, ['-e', script, join(trackerDir, 'Tracker.xlsx'), op, arg.id ?? '', arg.status ?? ''], { cwd: appRoot, encoding: 'utf8', timeout: 30_000 });
  return JSON.parse(stdout) as Record<string, { status: string }>;
}

/** True when the page scrolls sideways (layout broken at this width). */
export const horizontalOverflow = (page: Page): Promise<{ doc: number; win: number; offenders: string[] }> =>
  page.evaluate(() => {
    const win = document.documentElement.clientWidth;
    const offenders: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('main *'))) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.right > win + 1) offenders.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} right=${Math.round(r.right)}`);
      if (offenders.length >= 8) break;
    }
    return { doc: document.documentElement.scrollWidth, win, offenders };
  });
