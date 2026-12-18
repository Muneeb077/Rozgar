/**
 * M5-4 acceptance through the real (unpackaged) app and its Watchlist screen:
 *
 *   empty state → Import companies… (main's open dialog stubbed to a synthetic .xlsx) → preview
 *   (counts, a review row ticked) → Import → the table shows the rows → switch one off → edit a link
 *   (main re-classifies it as a job board) → two watcher runs over a synthetic careers page (the first
 *   is the baseline, the second sees a new tech line) → an alert, nav badge 1 → Open careers page
 *   (external open stubbed in main) → Dismiss → the badge clears; Show dismissed brings it back.
 *   Also: Settings → Watchlist, axe, no CSP violations, screenshots under docs/loop/M5/screens/.
 *
 * Nothing reaches the internet: the seams (`tests/fixtures/m5-4/e2e-seams.ts`) give main a real
 * `HttpClient` over a fake transport that serves the careers page from a file the spec rewrites; the
 * net guard records anything else. `shell.openExternal` and every dialog are stubbed in main.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import { electron, expect, test, type ElectronApplication, type Page } from './net-guard';
import { skipFirstRunSetup } from './first-run';
import { MOCK_KEYCHAIN } from './launch-args';

test.describe.configure({ mode: 'serial' });

const appRoot = join(import.meta.dirname, '..', '..');
const SHOTS = join(appRoot, 'docs', 'loop', 'M5', 'screens');
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const CAREERS_URL = 'https://careers.pageco.example.com/jobs';

const page1 = (extra: string[] = []) => `<!doctype html><html><head><title>Careers at Page Co</title></head><body>
<header><nav><a href="/">Home</a> <a href="/about">About us</a></nav></header>
<main><h1>Join Page Co</h1><p>We build tools for logistics teams across Canada.</p>
<h2>Open roles</h2><ul><li>Office Coordinator</li><li>Customer Success Lead</li>${extra.map((l) => `<li>${l}</li>`).join('')}</ul></main>
<footer>© Page Co</footer></body></html>`;

let dir: string;
let pageFile: string;
let app: ElectronApplication;
let page: Page;
const consoleProblems: string[] = [];

test.beforeAll(async () => {
  test.setTimeout(180_000);
  dir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-m5-4-'));
  mkdirSync(SHOTS, { recursive: true });
  pageFile = join(dir, 'careers.html');
  writeFileSync(pageFile, page1());

  // A synthetic workbook (ExcelJS runs in a plain Node child: it does not load under Playwright's transform).
  const header = ['Company Name', 'Province', 'City', 'Website', 'Careers / Job Board Link', 'Link Type'];
  const sheets = {
    All: [
      header,
      ['Contoso Inc.', 'Ontario', 'Toronto', 'https://contoso.example.com', 'https://boards.greenhouse.io/contoso', 'greenhouse'],
      ['Example Gas Ltd.', 'Alberta', 'Calgary', null, 'https://examplegas.wd3.myworkdayjobs.com/en-US/ExampleGas', 'workday'],
      ['Page Co', 'BC', 'Vancouver', null, CAREERS_URL, 'careers_page'],
      ['Doc Co', 'BC', null, null, 'https://doc.workday.com/course-manuals/x.html', 'workday'],
    ],
    'Not Verified (page unreachable)': [header, ['Unverified Co', 'ON', null, null, 'https://unverified.example.com/careers', 'careers_page']],
  };
  const file = join(dir, 'companies.xlsx');
  const script = `
    const ExcelJS = require('exceljs');
    const [file, json] = process.argv.slice(1);
    const wb = new ExcelJS.Workbook();
    for (const [name, rows] of Object.entries(JSON.parse(json))) {
      const ws = wb.addWorksheet(name);
      for (const r of rows) ws.addRow(r.map((c) => (c === null ? undefined : c)));
    }
    wb.xlsx.writeFile(file).catch((e) => { console.error(e); process.exit(1); });
  `;
  execFileSync(process.execPath, ['-e', script, file, JSON.stringify(sheets)], { cwd: appRoot });

  await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      outDir: join(dir, 'seams'),
      emptyOutDir: false,
      minify: false,
      target: 'node22',
      ssr: join(appRoot, 'tests', 'fixtures', 'm5-4', 'e2e-seams.ts'),
      rollupOptions: { output: { entryFileNames: 'seams.mjs', format: 'es' } },
    },
    ssr: { noExternal: true, external: ['electron'] },
  });

  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  env['ROZGAR_E2E_SEAMS'] = join(dir, 'seams', 'seams.mjs');
  env['ROZGAR_E2E_M5_4_PAGE'] = pageFile;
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
  await app.evaluate(({ dialog, shell }, path) => {
    const g = globalThis as Record<string, unknown>;
    g['__opened'] = [];
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
    // "Open a link to careers.pageco.example.com?" → Open in browser.
    dialog.showMessageBox = () => Promise.resolve({ response: 0, checkboxChecked: false });
    shell.openExternal = (url: string) => {
      (g['__opened'] as string[]).push(url);
      return Promise.resolve();
    };
  }, file);
});

test.afterAll(async () => {
  await app?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

async function axe(): Promise<string[]> {
  await page.evaluate(AXE_SOURCE);
  return page.evaluate(async () => {
    const r = await (window as unknown as { axe: { run: (n: Element, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } }).axe.run(document.body, {
      resultTypes: ['violations'],
      rules: { region: { enabled: false } },
    });
    return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  });
}

const nav = () => page.getByRole('navigation', { name: 'Main' });
const badge = () => nav().getByTestId('nav-count-watchlist');

async function companyId(name: string): Promise<number> {
  const list = await page.evaluate((q) => window.rozgar.watchlist.list({ q }), name);
  const e = list.entries.find((x) => x.name === name);
  if (!e) throw new Error(`${name} not on the watchlist`);
  return e.id;
}

/** Starts a one-company check and waits until it finished (its `lastCheckedAt` moved). */
async function checkPage(id: number): Promise<void> {
  const before = (await page.evaluate((cid) => window.rozgar.watchlist.list({}).then((l) => l.entries.find((e) => e.id === cid)?.lastCheckedAt ?? null), id)) ?? '';
  await expect.poll(() => page.evaluate((cid) => window.rozgar.watchlist.checkNow({ companyId: cid }).then((r) => r.started), id), { timeout: 20_000 }).toBe(true);
  await expect
    .poll(() => page.evaluate((cid) => window.rozgar.watchlist.list({}).then((l) => l.entries.find((e) => e.id === cid)?.lastCheckedAt ?? ''), id), { timeout: 30_000 })
    .not.toBe(before);
}

test('empty watchlist explains itself and offers the import', async () => {
  await nav().getByRole('button', { name: 'Watchlist' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Watchlist' })).toBeFocused();
  await expect(page.getByText('No companies on your watchlist yet.')).toBeVisible();
  await expect(badge()).toHaveCount(0);
  expect(await axe()).toEqual([]);
});

test('import: preview → tick a review row → import → the table shows the rows', async () => {
  await page.getByRole('button', { name: 'Import companies…' }).click();
  const preview = page.getByTestId('import-preview');
  await expect(preview).toBeVisible();
  await expect(preview).toContainText('companies.xlsx: 5 rows');
  const counts = preview.getByTestId('import-counts');
  await expect(counts).toContainText('Job boards Rozgar will read2Greenhouse 1 · Workday 1');
  await expect(counts).toContainText('Careers pages Rozgar will watch for changes2');
  await expect(preview.getByTestId('review-group-not_a_careers_page')).toContainText('Doc Co');
  await expect(preview.getByTestId('import-off')).toContainText('Not verified (off): 1');
  expect(await axe()).toEqual([]);
  await page.screenshot({ path: join(SHOTS, 'import-preview.png') });

  await preview.getByRole('checkbox', { name: 'Include Doc Co anyway' }).check();
  await page.getByTestId('import-commit').click();
  await expect(page.getByText(/Import done: 5 added, 0 updated, 0 skipped, 1 added switched off\./)).toBeVisible();
  const table = page.getByTestId('watchlist-table');
  for (const name of ['Contoso Inc.', 'Doc Co', 'Example Gas Ltd.', 'Page Co', 'Unverified Co']) await expect(table.getByRole('button', { name })).toBeVisible();
  const row = (name: string) => table.locator('tr', { has: page.getByRole('button', { name, exact: true }) });
  await expect(row('Contoso Inc.')).toContainText('Greenhouse board');
  await expect(row('Example Gas Ltd.')).toContainText('Workday board');
  await expect(row('Page Co')).toContainText('Careers page');
  await expect(row('Doc Co')).toContainText('Needs review');
  await expect(row('Doc Co')).toContainText('Not a careers page');
  await expect(row('Unverified Co')).toContainText('Off');
  await expect(page.getByTestId('watchlist-totals')).toContainText('5 companies');
});

test('switch one off; filter by status', async () => {
  const table = page.getByTestId('watchlist-table');
  await table.getByRole('checkbox', { name: 'Watch Example Gas Ltd.' }).uncheck();
  await expect(page.getByText('Example Gas Ltd. is off.')).toBeVisible();
  await expect(table.locator('tr', { hasText: 'Example Gas Ltd.' })).toContainText('Off');
  await page.getByLabel('Status').selectOption('off');
  await expect(page.getByTestId('watchlist-count')).toHaveText('Showing 1–2 of 2 companies that match.');
  await page.getByLabel('Status').selectOption('any');
  await expect(page.getByTestId('watchlist-count')).toHaveText('Showing 1–5 of 5 companies.');
});

test('edit a link: main re-classifies it and the dialog shows the new mode', async () => {
  await page.getByTestId('watchlist-table').getByRole('button', { name: 'Doc Co' }).click();
  const dialog = page.getByTestId('company-dialog');
  await expect(dialog.getByTestId('company-reason')).toContainText('does not look like a careers page');
  await page.getByRole('button', { name: 'Edit link' }).click();
  await dialog.getByLabel('Careers page or job-board link').fill('https://jobs.lever.co/doc-co');
  await dialog.getByRole('button', { name: 'Save link' }).click();
  await expect(page.getByText('Link saved. Rozgar reads its Lever job board.')).toBeVisible();
  await expect(dialog.getByTestId('company-watching')).toHaveText('Lever board');
  expect(await axe()).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('watchlist-table').locator('tr', { hasText: 'Doc Co' })).toContainText('Lever board');
});

test('watcher run creates an alert → badge 1 → open page → dismiss → badge clears', async () => {
  test.setTimeout(120_000);
  const id = await companyId('Page Co');
  // Leave the screen, so the badge is the shell's (not refreshed by the screen).
  await nav().getByRole('button', { name: 'Review' }).click();
  await checkPage(id); // baseline: no alert
  expect(await page.evaluate(() => window.rozgar.watchlist.summary().then((s) => s.unreadAlerts))).toBe(0);
  writeFileSync(pageFile, page1(['Senior Backend Developer', '<script>window.__pwned = 1</script>Data Engineer']));
  await checkPage(id);
  await expect.poll(() => page.evaluate(() => window.rozgar.watchlist.summary().then((s) => s.unreadAlerts))).toBe(1);

  // The shell re-reads the badge when the window gets focus or the screen opens.
  await nav().getByRole('button', { name: /^Watchlist/ }).click();
  await expect(badge()).toHaveText('1 new careers page alerts');
  const alerts = page.getByTestId('watch-alerts');
  const card = alerts.getByTestId('watch-alert');
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('Page Co');
  await expect(card).toContainText('British Columbia · Vancouver');
  await expect(card).toContainText('Careers page changed · ');
  await expect(card).toContainText('Senior Backend Developer');
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
  expect(await axe()).toEqual([]);
  await page.screenshot({ path: join(SHOTS, 'watchlist-alert.png') });

  await card.getByRole('button', { name: /Open careers page of Page Co/ }).click();
  await expect.poll(() => app.evaluate(() => (globalThis as Record<string, unknown>)['__opened'] as string[])).toEqual([CAREERS_URL]);

  await card.getByRole('button', { name: /Dismiss alert for Page Co/ }).click();
  await expect(alerts.getByTestId('watch-alert')).toHaveCount(0);
  await expect(badge()).toHaveCount(0);
  await alerts.getByRole('checkbox', { name: 'Show dismissed' }).check();
  await expect(alerts.getByTestId('watch-alert')).toHaveCount(1);
  await expect(alerts.getByTestId('watch-alert')).toContainText('Dismissed');
});

test('settings → watchlist: interval, keyword, save', async () => {
  await nav().getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('tab', { name: 'Watchlist' }).click();
  const panel = page.getByTestId('settings-watchlist');
  await panel.getByLabel('How often').selectOption('48');
  await panel.getByLabel('New keyword').fill('Kotlin');
  await panel.getByRole('button', { name: 'Add' }).click();
  await expect(panel.getByRole('list', { name: 'Extra keywords' })).toContainText('Kotlin');
  // Before the save toast (it fades in, which axe reads as low contrast mid-animation).
  expect(await axe()).toEqual([]);
  await page.screenshot({ path: join(SHOTS, 'settings-watchlist.png') });
  await panel.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Watchlist settings saved.')).toBeVisible();
  const saved = await page.evaluate(() => window.rozgar.settings.get().then((v) => v.settings.watchlist));
  expect(saved).toEqual({ pageChecksEnabled: true, pageCheckIntervalHours: 48, extraKeywords: ['Kotlin'] });
});

test('no CSP violations and no console errors', async () => {
  expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
  expect(consoleProblems.filter((m) => !/DevTools|Autofill/i.test(m))).toEqual([]);
});
