/**
 * Tester A (M5, round 1), through the real unpackaged app:
 * - an import of 66 synthetic companies (select-all of a review group, a "not verified" sheet);
 * - paging (50 a page) and the filters with more than 50 companies; the filters reset the page;
 * - the watcher's app notice links to the Watchlist; Dismiss all clears the badge;
 * - the company dialog's Open page; Settings → Watchlist off switch disables Check now and is saved;
 * - axe on each state.
 *
 * Nothing reaches the internet: the M5-4 seams (`tests/fixtures/m5-4/e2e-seams.ts`) serve the one
 * careers page from a file; the net guard records anything else. Dialogs and openExternal are stubbed.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'vite';
import { electron, expect, test, type ElectronApplication, type Page } from './net-guard';
import { skipFirstRunSetup } from './first-run';
import { MOCK_KEYCHAIN } from './launch-args';

test.describe.configure({ mode: 'serial' });

const appRoot = join(import.meta.dirname, '..', '..');
const AXE_SOURCE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const CAREERS_URL = 'https://careers.pageco.example.com/jobs';

const careers = (extra: string[] = []) => `<!doctype html><html><body><main><h1>Careers at Page Co</h1>
<h2>Open positions</h2><ul><li>Office Coordinator</li><li>Customer Success Lead</li>${extra.map((l) => `<li>${l}</li>`).join('')}</ul>
${Array.from({ length: 14 }, (_, i) => `<p>Benefit ${i + 1} for our people</p>`).join('')}</main></body></html>`;

let dir: string;
let pageFile: string;
let app: ElectronApplication;
let page: Page;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  dir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-m5-tA-'));
  pageFile = join(dir, 'careers.html');
  writeFileSync(pageFile, careers());

  const header = ['Company Name', 'Province', 'City', 'Website', 'Careers / Job Board Link', 'Link Type'];
  const rows: (string | null)[][] = [];
  for (let i = 1; i <= 60; i++) {
    const n = String(i).padStart(3, '0');
    rows.push([`Company ${n}`, i % 2 === 0 ? 'Ontario' : 'British Columbia', 'Exampleville', null, `https://c${n}.example.com/careers`, 'careers_page']);
  }
  rows.push(['Page Co', 'BC', 'Vancouver', null, CAREERS_URL, 'careers_page']);
  rows.push(['Board One', 'ON', 'Toronto', null, 'https://boards.greenhouse.io/boardone', 'greenhouse']);
  rows.push(['Board Two', 'ON', 'Toronto', null, 'https://jobs.lever.co/boardtwo', 'lever']);
  rows.push(['Tips One', 'AB', null, null, 'https://tips-one.example.com/job-search-tips/', 'careers_page']);
  rows.push(['Tips Two', 'AB', null, null, 'https://tips-two.example.com/blog/careers', 'careers_page']);
  const sheets = { All: [header, ...rows], 'Not Verified (page unreachable)': [header, ['Ghost Co', 'NS', null, null, 'https://ghost.example.com/careers', 'careers_page']], Summary: [['x'], ['y']] };
  const file = join(dir, 'many.xlsx');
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
  await page.waitForLoadState('domcontentloaded');
  await skipFirstRunSetup(page);
  await app.evaluate(({ dialog, shell }, path) => {
    const g = globalThis as Record<string, unknown>;
    g['__opened'] = [];
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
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
const count = () => page.getByTestId('watchlist-count');
const rowsShown = () => page.getByTestId('watchlist-table').locator('tbody tr');

test('import 66 companies with a select-all review group and the off sheet', async () => {
  await nav().getByRole('button', { name: 'Watchlist' }).click();
  await page.getByRole('button', { name: 'Import companies…' }).click();
  const preview = page.getByTestId('import-preview');
  await expect(preview).toBeVisible();
  await expect(preview.getByTestId('import-counts')).toContainText('Careers pages Rozgar will watch for changes62');
  await expect(preview.getByTestId('import-off')).toContainText('Not verified (off): 1');
  const group = preview.getByTestId('review-group-not_a_careers_page');
  await expect(group).toContainText('Tips One');
  await group.getByRole('checkbox', { name: /^Include all 2/ }).check();
  await expect(group.getByRole('checkbox', { name: 'Include Tips Two anyway' })).toBeChecked();
  expect(await axe()).toEqual([]);
  await page.getByTestId('import-commit').click();
  await expect(page.getByText(/Import done: 66 added/)).toBeVisible();
  await expect(count()).toHaveText('Showing 1–50 of 66 companies.');
});

test('paging: 50 a page, Next / Previous, and filters go back to page 1', async () => {
  await expect(rowsShown()).toHaveCount(50);
  const pager = page.getByRole('navigation', { name: 'Pages' });
  await pager.getByRole('button', { name: 'Next' }).click();
  await expect(count()).toHaveText('Showing 51–66 of 66 companies.');
  await expect(rowsShown()).toHaveCount(16);
  await expect(pager.getByRole('button', { name: 'Next' })).toBeDisabled();
  expect(await axe()).toEqual([]);
  await pager.getByRole('button', { name: 'Previous' }).click();
  await expect(count()).toHaveText('Showing 1–50 of 66 companies.');
  await pager.getByRole('button', { name: 'Next' }).click();
  await expect(count()).toHaveText('Showing 51–66 of 66 companies.');
  // A filter resets to the first page.
  await page.getByLabel('Province').selectOption('ON');
  await expect(count()).toHaveText('Showing 1–32 of 32 companies that match.');
  await expect(pager).toHaveCount(0);
  await page.getByLabel('Watching').selectOption('board');
  await expect(count()).toHaveText('Showing 1–2 of 2 companies that match.');
  await page.getByRole('button', { name: 'Clear filters' }).first().click();
  await page.getByLabel('Search').fill('company 05');
  await expect(count()).toHaveText('Showing 1–10 of 10 companies that match.');
  await page.getByLabel('Search').fill('');
  await page.getByLabel('Status').selectOption('needs_review');
  await expect(count()).toHaveText('Showing 1–2 of 2 companies that match.');
  await page.getByLabel('Status').selectOption('off');
  await expect(count()).toHaveText('Showing 1–1 of 1 company that match.');
  await page.getByLabel('Status').selectOption('any');
  await expect(count()).toHaveText('Showing 1–50 of 66 companies.');
});

test('a watcher run with new tech lines raises one notice that opens the Watchlist', async () => {
  test.setTimeout(120_000);
  const id = await page.evaluate(() => window.rozgar.watchlist.list({ q: 'Page Co' }).then((l) => l.entries.find((e) => e.name === 'Page Co')!.id));
  const lastChecked = () => page.evaluate((cid) => window.rozgar.watchlist.list({ q: 'Page Co' }).then((l) => l.entries.find((e) => e.id === cid)?.lastCheckedAt ?? ''), id);
  const check = async () => {
    const before = await lastChecked();
    await expect.poll(() => page.evaluate((cid) => window.rozgar.watchlist.checkNow({ companyId: cid }).then((r) => r.started), id), { timeout: 20_000 }).toBe(true);
    await expect.poll(lastChecked, { timeout: 30_000 }).not.toBe(before);
  };
  await nav().getByRole('button', { name: 'Review' }).click();
  await check();
  writeFileSync(pageFile, careers(['Senior Backend Developer', 'Machine Learning Engineer']));
  await check();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const notice = page.getByText('1 careers page has new tech mentions');
  await expect(notice).toBeVisible({ timeout: 15_000 });
  expect(await axe()).toEqual([]);
  await page.getByRole('button', { name: 'Open the Watchlist' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Watchlist' })).toBeVisible();
  await expect(nav().getByTestId('nav-count-watchlist')).toHaveText(/^1/);
  // On the Watchlist the notice no longer offers the link.
  await expect(page.getByRole('button', { name: 'Open the Watchlist' })).toHaveCount(0);
  await page.getByTestId('alerts-dismiss-all').click();
  await expect(page.getByTestId('watch-alert')).toHaveCount(0);
  await expect(nav().getByTestId('nav-count-watchlist')).toHaveCount(0);
});

// B5-A12: dismissing the last unread alert resolves the "new tech mentions" notice.
test('B5-A12: after Dismiss all, the watcher notice is gone too', async () => {
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('1 careers page has new tech mentions')).toHaveCount(0, { timeout: 5_000 });
});

test('company dialog: Open page opens the stored https link', async () => {
  await page.getByLabel('Search').fill('Page Co');
  await expect(count()).toHaveText('Showing 1–1 of 1 company that match.');
  await page.getByTestId('watchlist-table').getByRole('button', { name: 'Page Co', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Page Co' });
  await dialog.getByRole('button', { name: 'Open page' }).click();
  await expect.poll(() => app.evaluate(() => (globalThis as Record<string, unknown>)['__opened'] as string[])).toEqual([CAREERS_URL]);
  expect(await axe()).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

// B5-A13: a board that answered 404 is archived; the row reads "Gone", its switch is disabled, and a
// new link un-archives it.
test('B5-A13: an archived board shows as Gone with its switch disabled; a new link revives it', async () => {
  test.setTimeout(120_000);
  const boardOne = () => page.evaluate(() => window.rozgar.watchlist.list({ q: 'Board One' }).then((l) => l.entries.find((e) => e.name === 'Board One')!));
  // Every board URL answers 404 through the seams, so a discovery run archives the imported boards.
  await page.evaluate(() => window.rozgar.discovery.runNow());
  await expect.poll(() => boardOne().then((e) => e.archivedAt), { timeout: 90_000 }).not.toBeNull();
  await page.getByLabel('Search').fill('Board One');
  await expect(count()).toHaveText('Showing 1–1 of 1 company that match.');
  const row = rowsShown().first();
  await expect(row.getByTestId('status-gone')).toContainText('Gone');
  await expect(row.getByTestId('status-gone')).toContainText('Board not found');
  await expect(row.getByRole('checkbox', { name: 'Watch Board One' })).toBeDisabled();
  expect(await axe()).toEqual([]);
  await page.getByTestId('watchlist-table').getByRole('button', { name: 'Board One', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Board One' });
  await expect(dialog.getByTestId('company-reason')).toContainText('no longer exists');
  await expect(dialog.getByRole('checkbox', { name: 'Watch this company' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Edit link' }).click();
  await dialog.getByLabel('Careers page or job-board link').fill('https://boards.greenhouse.io/boardonenew');
  await dialog.getByRole('button', { name: 'Save link' }).click();
  await expect(page.getByText(/Link saved\./)).toBeVisible();
  await expect(dialog.getByTestId('status-gone')).toHaveCount(0);
  await expect(dialog.getByRole('checkbox', { name: 'Watch this company' })).toBeEnabled();
  expect(await boardOne()).toMatchObject({ archivedAt: null, boardSlug: 'boardonenew' });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.getByLabel('Search').fill('');
});

test('Settings → Watchlist: switching checks off disables Check now and is saved', async () => {
  await nav().getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('tab', { name: 'Watchlist' }).click();
  const panel = page.getByTestId('settings-watchlist');
  await expect(panel.getByTestId('watchlist-check-now')).toBeEnabled();
  await panel.getByRole('checkbox', { name: /Check careers pages/ }).uncheck();
  await expect(panel.getByTestId('watchlist-check-now')).toBeDisabled();
  await expect(panel.getByLabel('How often')).toBeDisabled();
  await panel.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Watchlist settings saved.')).toBeVisible();
  const saved = await page.evaluate(() => window.rozgar.settings.get().then((v) => v.settings.watchlist));
  expect(saved.pageChecksEnabled).toBe(false);
  // The four new board sources are listed in Settings → Sources and default on.
  const sources = await page.evaluate(() => window.rozgar.settings.get().then((v) => v.settings.discovery.sources));
  for (const s of ['smartrecruiters', 'workable', 'recruitee', 'workday'] as const) expect(sources[s]).toEqual({ enabled: true });
});
