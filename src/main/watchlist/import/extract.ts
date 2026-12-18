/**
 * Sheet extraction for the watchlist import (M5-1). Runs **only** inside the tracker's ExcelJS worker
 * (`runExcelRequest`, B2-02), never on the main thread: a workbook that still needs gigabytes or minutes
 * after the zip guard kills that resource-limited process, not main.
 *
 * Every cell becomes text, cut to `maxCellChars`. Formulas are never evaluated: a formula cell gives
 * its cached result (ExcelJS reads `<v>`), or nothing. Hyperlink cells keep both text and target.
 */
import ExcelJS from 'exceljs';
import { csvRecords, detectDelimiter } from '../../sources/jobbank';
import type { RawSheet, SheetCell, SheetsOutcome, SheetsRequest } from './extract-types';

class TooLarge extends Error {}

const cut = (s: string, max: number): string => (s.length > max ? s.slice(0, max) : s);

function scalarText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString();
  return '';
}

/** A cell value as text (see the module comment); `link` only for a hyperlink cell. */
export function cellToText(value: unknown, maxChars: number): SheetCell {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'object' || value instanceof Date) return cut(scalarText(value), maxChars);
  const v = value as Record<string, unknown>;
  if (Array.isArray(v.richText)) {
    let text = '';
    for (const run of v.richText as unknown[]) {
      const t = (run as { text?: unknown } | null)?.text;
      if (typeof t === 'string') text += t;
      if (text.length >= maxChars) break;
    }
    return cut(text, maxChars);
  }
  if (typeof v.hyperlink === 'string') {
    const inner = cellToText(v.text, maxChars);
    const text = typeof inner === 'string' ? inner : inner.text;
    return { text, link: cut(v.hyperlink, maxChars) };
  }
  if ('formula' in v || 'sharedFormula' in v || 'result' in v) {
    // Cached value only; an error result (`{ error: '#REF!' }`) or none gives ''.
    const r = v.result;
    return r !== null && typeof r === 'object' && !(r instanceof Date) ? cellToText(r, maxChars) : cut(scalarText(r), maxChars);
  }
  return '';
}

function isEmptyRow(row: SheetCell[]): boolean {
  return row.every((c) => (typeof c === 'string' ? c.trim() === '' : c.text.trim() === '' && c.link.trim() === ''));
}

async function fromXlsx(req: SheetsRequest): Promise<RawSheet[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(req.data.buffer, req.data.byteOffset, req.data.byteLength) as unknown as ExcelJS.Buffer);
  if (wb.worksheets.length === 0) throw new Error('no sheets');
  if (wb.worksheets.length > req.limits.maxSheets) throw new TooLarge();
  const { maxColumns, maxCellChars, maxRows } = req.limits;
  let total = 0;
  const sheets: RawSheet[] = [];
  for (const ws of wb.worksheets) {
    const rows: SheetCell[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const cells: SheetCell[] = [];
      const width = Math.min(row.cellCount, maxColumns);
      for (let c = 1; c <= width; c++) cells.push(cellToText(row.getCell(c).value, maxCellChars));
      if (isEmptyRow(cells)) return;
      if (++total > maxRows) throw new TooLarge();
      rows.push(cells);
    });
    sheets.push({ name: cut(ws.name, 100), rows });
  }
  return sheets;
}

function fromText(req: SheetsRequest): RawSheet[] {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(req.data);
  } catch {
    throw new Error('not utf-8');
  }
  const { maxColumns, maxCellChars, maxRows } = req.limits;
  const rows: SheetCell[][] = [];
  for (const record of csvRecords(text, req.kind === 'tsv' ? '\t' : detectDelimiter(text))) {
    const cells = record.slice(0, maxColumns).map((f) => cut(f, maxCellChars));
    if (isEmptyRow(cells)) continue;
    if (rows.length >= maxRows) throw new TooLarge();
    rows.push(cells);
  }
  return [{ name: 'CSV', rows }];
}

/** Runs one extraction. Never throws: unreadable input is `corrupt`, input over the limits `too_large`. */
export async function extractSheets(req: SheetsRequest): Promise<SheetsOutcome> {
  try {
    const sheets = req.kind === 'xlsx' ? await fromXlsx(req) : fromText(req);
    return { status: 'ok', sheets };
  } catch (err) {
    return err instanceof TooLarge ? { status: 'too_large' } : { status: 'corrupt' };
  }
}
