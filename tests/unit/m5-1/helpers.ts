/**
 * M5-1 test helpers: synthetic workbooks (built with ExcelJS in the test, never real data) and an
 * in-process stand-in for the ExcelJS worker host.
 */
import ExcelJS from 'exceljs';
import type { ExcelHost } from '../../../src/main/tracker/excel-host';
import { runExcelRequest } from '../../../src/main/tracker/worker-ops';

/** The column layout of the user's spreadsheets (names only; every value in the tests is invented). */
export const HEADER = [
  'Company Name',
  'Province',
  'City',
  'Source',
  'Corporation #',
  'Website',
  'Careers / Job Board Link',
  'Link Type',
  'Total Open Jobs',
  'Tech Jobs Found',
  'Sample Tech Roles',
  'Checked At',
];

export type CellInput = string | number | null | { text: string; hyperlink: string } | { formula: string; result?: string | number };

/** A row in the {@link HEADER} layout. */
export function row(name: string, province: string, careers: CellInput, opts: { website?: CellInput; city?: string; linkType?: string; tech?: number } = {}): CellInput[] {
  return [name, province, opts.city ?? 'Exampleville', 'Registry', '123', opts.website ?? null, careers, opts.linkType ?? 'careers_page', 3, opts.tech ?? 1, 'Developer', '2026-12-01'];
}

/** An .xlsx with the given sheets (sheet name -> rows, the first row usually the header). */
export async function workbook(sheets: Record<string, CellInput[][]>): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  for (const [name, rows] of Object.entries(sheets)) {
    const ws = wb.addWorksheet(name);
    for (const r of rows) ws.addRow(r.map((c) => (c === null ? undefined : c)));
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Runs worker requests in this process (unit tests; the integration test uses the real child). */
export function inProcessHost(): ExcelHost {
  return { run: (req) => runExcelRequest(req), close: async () => {} };
}
