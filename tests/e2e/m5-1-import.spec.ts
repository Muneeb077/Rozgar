/**
 * M5-1 through the real (unpackaged) app: the watchlist import runs ExcelJS in Electron's
 * `utilityProcess` (the built `out/main/tracker-worker.js`), behind main's own open dialog (stubbed in
 * main). Pick -> preview -> commit -> list, from the renderer bridge. The workbook is synthetic; the
 * path never reaches the renderer. No network.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { electron, expect, test, type ElectronApplication, type Page } from './net-guard';
import { MOCK_KEYCHAIN } from './launch-args';

test.describe.configure({ mode: 'serial' });

const appRoot = join(import.meta.dirname, '..', '..');
let app: ElectronApplication;
let page: Page;
let dir: string;
let file: string;

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-m5-1-'));
  const header = ['Company Name', 'Province', 'City', 'Website', 'Careers / Job Board Link', 'Link Type'];
  const sheets = {
    All: [
      header,
      ['Contoso Inc.', 'Ontario', 'Toronto', 'https://contoso.example', 'https://boards.greenhouse.io/contoso', 'greenhouse'],
      ['Example Gas Ltd.', 'Alberta', 'Calgary', null, 'https://examplegas.wd3.myworkdayjobs.com/en-US/ExampleGas', 'workday'],
      ['Page Co', 'BC', 'Vancouver', null, 'http://www.page-co.example/careers', 'careers_page'],
      ['Doc Co', 'BC', null, null, 'https://doc.workday.com/course-manuals/x.html', 'workday'],
    ],
    'Not Verified (page unreachable)': [header, ['Unverified Co', 'ON', null, null, 'https://unverified.example/careers', 'careers_page']],
  };
  mkdirSync(join(dir, 'Private Folder Name'));
  file = join(dir, 'Private Folder Name', 'companies.xlsx');
  // ExcelJS does not load under Playwright's test transform: build the synthetic workbook in a plain Node child.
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

  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  app = await electron.launch({ args: [appRoot, `--user-data-dir=${join(dir, 'userData')}`, MOCK_KEYCHAIN], cwd: appRoot, env });
  page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
  }, file);
});

test.afterAll(async () => {
  await app?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test('import: pick -> preview -> commit -> list', async () => {
  const preview = await page.evaluate(() => window.rozgar.watchlist.importPick());
  expect(JSON.stringify(preview)).not.toContain('Private Folder Name');
  if (!('token' in preview)) throw new Error('cancelled');
  expect(preview).toMatchObject({ fileName: 'companies.xlsx', totalRows: 5, offRows: 1 });
  expect(preview.counts).toMatchObject({ page: 2, needsReview: 1, off: 1, alreadyKnown: 0 });
  expect(preview.counts.board).toMatchObject({ greenhouse: 1, workday: 1 });
  expect(preview.reviewRows.map((r) => [r.name, r.reason])).toEqual([['Doc Co', 'not_a_careers_page']]);

  const result = await page.evaluate((token) => window.rozgar.watchlist.importCommit({ token, includeRowIds: [], includeOff: false }), preview.token);
  expect(result).toMatchObject({ added: 4, merged: 0, off: 1, skipped: 1 });

  const list = await page.evaluate(() => window.rozgar.watchlist.list({}));
  const names = list.entries.map((e) => e.name);
  expect(names).toEqual(expect.arrayContaining(['Contoso Inc.', 'Example Gas Ltd.', 'Page Co', 'Unverified Co']));
  expect(list.entries.find((e) => e.name === 'Page Co')).toMatchObject({ watchMode: 'page', careersUrl: 'https://www.page-co.example/careers', province: 'BC' });
  expect(list.entries.find((e) => e.name === 'Unverified Co')).toMatchObject({ enabled: false });
  expect(await page.evaluate(() => window.rozgar.watchlist.summary())).toMatchObject({ needsReview: 0 });
});
