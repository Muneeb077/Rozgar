/**
 * Workbook logic for Tracker.xlsx, independent of the filesystem: build a new tracker, find the tracker
 * sheet and its columns in a workbook the user has edited, append a row, and read statuses back.
 *
 * Columns are located by header text, so user-added, reordered or renamed-alias columns are tolerated.
 * Values are only ever written to the seven whitelisted columns (`TRACKER_COLUMNS`).
 */
import ExcelJS from 'exceljs';
import { TRACKER_STATUSES } from '../../shared/contracts/application';
import {
  ROZGAR_ID_RE,
  TRACKER_COLUMNS,
  TRACKER_SHEET_NAME,
  columnForHeader,
  parseTrackerStatus,
  type TrackerColumnKey,
  type TrackerStatus,
} from './columns';
import { cellText, safeCellText, safeHyperlink } from './sanitize';

/** The only data a tracker row is built from. Extra properties on the input are never read. */
export interface TrackerRowData {
  rozgarId: string;
  /** When the user applied (ISO date-time or Date); written as a local calendar date. */
  appliedAt: string | Date;
  company: string;
  position: string;
  jobLink: string;
  jobDescription: string;
}

export type TrackerCellValue = string | Date | { text: string; hyperlink: string };

export type TrackerIssueKind = 'missing_id' | 'invalid_id' | 'duplicate_id' | 'unknown_status';
export interface TrackerIssue {
  kind: TrackerIssueKind;
  /** 1-based spreadsheet row number. */
  row: number;
  /** The offending cell text, clipped to 100 characters. */
  value: string;
}

export const MAX_REPORTED_ISSUES = 200;
/** Rows after the header that carry the Status dropdown, beyond the last data row. */
const VALIDATION_HEADROOM = 1000;
const HEADER_SCAN_ROWS = 20;
const DATA_ROW_HEIGHT = 45;

const STATUS_LIST_FORMULA = `"${TRACKER_STATUSES.join(',')}"`;

export interface TrackerSheet {
  sheet: ExcelJS.Worksheet;
  headerRow: number;
  /** Column numbers (1-based) of the tracker columns that are present. */
  columns: Partial<Record<TrackerColumnKey, number>>;
}

// ---------------------------------------------------------------------------------------------
// Building and locating
// ---------------------------------------------------------------------------------------------

export function newWorkbook(now: Date): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Rozgar';
  wb.lastModifiedBy = 'Rozgar';
  wb.created = now;
  wb.modified = now;
  addTrackerSheet(wb, TRACKER_SHEET_NAME);
  return wb;
}

function uniqueSheetName(wb: ExcelJS.Workbook, base: string): string {
  const taken = new Set(wb.worksheets.map((w) => w.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) {
    const name = `${base} (${i})`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

/** Adds a styled tracker sheet: header row, frozen header, widths, autofilter, Status dropdown. */
export function addTrackerSheet(wb: ExcelJS.Workbook, name: string): TrackerSheet {
  const sheet = wb.addWorksheet(uniqueSheetName(wb, name), {
    views: [{ state: 'frozen', ySplit: 1, xSplit: 0, topLeftCell: 'A2', activeCell: 'A2' }],
  });
  const columns: Partial<Record<TrackerColumnKey, number>> = {};
  TRACKER_COLUMNS.forEach((c, i) => {
    const col = i + 1;
    columns[c.key] = col;
    sheet.getColumn(col).width = c.width;
    styleHeaderCell(sheet.getCell(1, col), c.header);
  });
  sheet.getRow(1).height = 20;
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: TRACKER_COLUMNS.length } };
  const ts: TrackerSheet = { sheet, headerRow: 1, columns };
  applyStatusValidation(ts);
  return ts;
}

function styleHeaderCell(cell: ExcelJS.Cell, header: string): void {
  cell.value = header;
  cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E79' } };
  cell.alignment = { vertical: 'middle', horizontal: 'left' };
  cell.border = { bottom: { style: 'thin', color: { argb: 'FF999999' } } };
}

function headerColumns(sheet: ExcelJS.Worksheet, rowNumber: number): Partial<Record<TrackerColumnKey, number>> {
  const columns: Partial<Record<TrackerColumnKey, number>> = {};
  sheet.getRow(rowNumber).eachCell({ includeEmpty: false }, (cell, col) => {
    const key = columnForHeader(cellText(cell.value));
    if (key && columns[key] === undefined) columns[key] = col;
  });
  return columns;
}

/**
 * Finds the tracker table in a sheet: the first of the top rows whose cells include a "Rozgar ID"
 * header, or failing that at least three tracker headers.
 */
export function locateInSheet(sheet: ExcelJS.Worksheet): TrackerSheet | null {
  let fallback: TrackerSheet | null = null;
  const last = Math.min(sheet.rowCount, HEADER_SCAN_ROWS);
  for (let r = 1; r <= last; r++) {
    const columns = headerColumns(sheet, r);
    if (columns.rozgarId !== undefined) return { sheet, headerRow: r, columns };
    if (!fallback && Object.keys(columns).length >= 3) fallback = { sheet, headerRow: r, columns };
  }
  return fallback;
}

/** The tracker sheet: the first sheet with a tracker header, preferring one with a Rozgar ID column. */
export function locateTracker(wb: ExcelJS.Workbook): TrackerSheet | null {
  let fallback: TrackerSheet | null = null;
  for (const sheet of wb.worksheets) {
    if (sheet.state !== 'visible' && sheet.state !== undefined) continue;
    const found = locateInSheet(sheet);
    if (found?.columns.rozgarId !== undefined) return found;
    fallback ??= found;
  }
  return fallback;
}

/**
 * Adds header cells for any tracker column the user deleted, to the right of the last used header
 * cell. Returns the headers that were added.
 */
export function ensureColumns(ts: TrackerSheet): string[] {
  const added: string[] = [];
  const header = ts.sheet.getRow(ts.headerRow);
  let next = Math.max(header.cellCount, 0) + 1;
  for (const c of TRACKER_COLUMNS) {
    if (ts.columns[c.key] !== undefined) continue;
    while (cellText(header.getCell(next).value).trim() !== '') next++;
    styleHeaderCell(header.getCell(next), c.header);
    if (!ts.sheet.getColumn(next).width) ts.sheet.getColumn(next).width = c.width;
    ts.columns[c.key] = next;
    added.push(c.header);
    next++;
  }
  return added;
}

// ---------------------------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------------------------

function localCalendarDate(value: string | Date): Date {
  const ymd = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  if (ymd) return new Date(Date.UTC(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3])));
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) throw new RangeError('invalid date');
  // Excel dates have no time zone; store the user's local calendar day at UTC midnight.
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
}

/**
 * The whitelist (SECURITY §4.3): builds exactly the seven tracker cells from named fields of `row`.
 * Nothing else on the input object can reach the spreadsheet.
 */
export function buildTrackerCells(
  row: TrackerRowData,
  status: TrackerStatus,
): { cells: Record<TrackerColumnKey, TrackerCellValue>; truncated: TrackerColumnKey[] } {
  const truncated: TrackerColumnKey[] = [];
  const text = (key: TrackerColumnKey, value: string) => {
    const r = safeCellText(value);
    if (r.truncated) truncated.push(key);
    return r.text;
  };
  const link = safeHyperlink(row.jobLink);
  const cells: Record<TrackerColumnKey, TrackerCellValue> = {
    date: localCalendarDate(row.appliedAt),
    company: text('company', row.company),
    position: text('position', row.position),
    jobLink: link ? { text: link, hyperlink: link } : text('jobLink', row.jobLink),
    jobDescription: text('jobDescription', row.jobDescription),
    status,
    rozgarId: row.rozgarId,
  };
  return { cells, truncated };
}

const rowIsBlank = (sheet: ExcelJS.Worksheet, r: number) =>
  !sheet.getRow(r).values ||
  (sheet.getRow(r).values as unknown[]).every((v) => v === undefined || v === null || cellText(v as ExcelJS.CellValue).trim() === '');

/** Last row after the header that holds any value (user-typed rows included). */
export function lastDataRow(ts: TrackerSheet): number {
  for (let r = ts.sheet.rowCount; r > ts.headerRow; r--) if (!rowIsBlank(ts.sheet, r)) return r;
  return ts.headerRow;
}

/** The row holding `rozgarId`, or null. */
export function findRowById(ts: TrackerSheet, rozgarId: string): number | null {
  const col = ts.columns.rozgarId;
  if (col === undefined) return null;
  for (let r = ts.headerRow + 1; r <= ts.sheet.rowCount; r++) {
    if (cellText(ts.sheet.getCell(r, col).value).trim() === rozgarId) return r;
  }
  return null;
}

/** Writes the whitelisted cells into a new row after the last data row; returns its row number. */
export function writeRow(ts: TrackerSheet, cells: Record<TrackerColumnKey, TrackerCellValue>): number {
  const r = lastDataRow(ts) + 1;
  const row = ts.sheet.getRow(r);
  for (const c of TRACKER_COLUMNS) {
    const col = ts.columns[c.key];
    if (col === undefined) continue;
    const cell = row.getCell(col);
    const value = cells[c.key];
    cell.value = value;
    cell.alignment = { vertical: 'top', wrapText: c.key === 'jobDescription' || c.key === 'position' };
    if (c.key === 'date') cell.numFmt = 'yyyy-mm-dd';
    if (c.key === 'jobLink' && typeof value === 'object' && !(value instanceof Date)) {
      cell.font = { color: { argb: 'FF0563C1' }, underline: true };
    }
  }
  row.height = DATA_ROW_HEIGHT;
  row.commit();
  return r;
}

interface DataValidationsModel {
  model: Record<string, ExcelJS.DataValidation | undefined>;
  add(address: string, validation: ExcelJS.DataValidation): void;
}

const CELL_OR_RANGE = /^([A-Z]{1,3})(\d+)(?::([A-Z]{1,3})(\d+))?$/;

/**
 * ExcelJS expands every validation range into per-cell entries on load, and its writer then re-merges
 * them in string order ("H10" before "H2"), which emits overlapping ranges that Excel may flag as
 * damaged. Re-group the entries into one non-overlapping range per column run before every save.
 */
export function compactValidations(dvs: DataValidationsModel): void {
  const groups = new Map<ExcelJS.DataValidation, Map<string, number[]>>();
  const ranges: [string, ExcelJS.DataValidation][] = [];
  for (const [address, v] of Object.entries(dvs.model)) {
    if (!v) continue;
    const m = CELL_OR_RANGE.exec(address);
    if (!m || m[3] !== undefined) {
      ranges.push([address, v]);
      continue;
    }
    const cols = groups.get(v) ?? new Map<string, number[]>();
    groups.set(v, cols);
    const rows = cols.get(m[1]!) ?? [];
    cols.set(m[1]!, rows);
    rows.push(Number(m[2]));
  }
  const model: Record<string, ExcelJS.DataValidation> = {};
  for (const [address, v] of ranges) model[address] = v;
  for (const [v, cols] of groups) {
    for (const [col, rows] of cols) {
      rows.sort((a, b) => a - b);
      let start = rows[0]!;
      let prev = start;
      for (let i = 1; i <= rows.length; i++) {
        const r = rows[i];
        if (r === prev + 1) {
          prev = r;
          continue;
        }
        model[`${col}${start}:${col}${prev}`] = v;
        if (r !== undefined) start = prev = r;
      }
    }
  }
  dvs.model = model;
}

/**
 * (Re)applies the Status dropdown as one range from below the header to `VALIDATION_HEADROOM` rows past
 * the data. Older per-cell or range validations on the Status column are replaced; validations the user
 * put on other columns are kept.
 */
export function applyStatusValidation(ts: TrackerSheet): void {
  const col = ts.columns.status;
  if (col === undefined) return;
  const letter = ts.sheet.getColumn(col).letter;
  // `Worksheet.dataValidations` exists at runtime but is missing from ExcelJS's type definitions.
  const dvs = (ts.sheet as unknown as { dataValidations: DataValidationsModel }).dataValidations;
  compactValidations(dvs);
  const model = dvs.model;
  for (const address of Object.keys(model)) {
    const m = CELL_OR_RANGE.exec(address);
    if (!m) continue;
    const [, c1, r1, c2, r2] = m;
    if (c1 !== letter || (c2 !== undefined && c2 !== letter)) continue;
    const top = Number(r1);
    const bottom = Number(r2 ?? r1);
    if (bottom <= ts.headerRow) continue;
    const v = model[address];
    delete model[address];
    // Keep any part of the user's range above the data rows (e.g. a whole-column validation).
    if (top <= ts.headerRow && v) model[`${letter}${top}:${letter}${ts.headerRow}`] = v;
  }
  const first = ts.headerRow + 1;
  const last = Math.max(lastDataRow(ts), ts.headerRow) + VALIDATION_HEADROOM;
  dvs.add(`${letter}${first}:${letter}${last}`, {
    type: 'list',
    allowBlank: true,
    formulae: [STATUS_LIST_FORMULA],
    showErrorMessage: true,
    errorStyle: 'stop',
    errorTitle: 'Status',
    error: `Choose one of: ${TRACKER_STATUSES.join(', ')}`,
  });
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

export interface ReadResult {
  statuses: Map<string, TrackerStatus>;
  issues: TrackerIssue[];
  /** Issues beyond `MAX_REPORTED_ISSUES` are counted, not listed. */
  issueCount: number;
  /** Non-blank rows below the header. */
  rowCount: number;
}

const clip = (s: string) => (s.length > 100 ? s.slice(0, 100) : s);

/** Reads Rozgar ID → Status. Blank rows are skipped; anything unrecognised is reported, never thrown. */
export function readStatusesFrom(ts: TrackerSheet): ReadResult {
  const statuses = new Map<string, TrackerStatus>();
  const seen = new Set<string>();
  const issues: TrackerIssue[] = [];
  let issueCount = 0;
  let rowCount = 0;
  const report = (kind: TrackerIssueKind, row: number, value: string) => {
    issueCount++;
    if (issues.length < MAX_REPORTED_ISSUES) issues.push({ kind, row, value: clip(value) });
  };
  const idCol = ts.columns.rozgarId;
  const statusCol = ts.columns.status;
  for (let r = ts.headerRow + 1; r <= ts.sheet.rowCount; r++) {
    if (rowIsBlank(ts.sheet, r)) continue;
    rowCount++;
    if (idCol === undefined || statusCol === undefined) continue;
    const id = cellText(ts.sheet.getCell(r, idCol).value).trim();
    if (id === '') {
      report('missing_id', r, '');
      continue;
    }
    if (!ROZGAR_ID_RE.test(id)) {
      report('invalid_id', r, id);
      continue;
    }
    if (seen.has(id)) {
      report('duplicate_id', r, id);
      continue;
    }
    seen.add(id);
    const raw = cellText(ts.sheet.getCell(r, statusCol).value);
    const status = parseTrackerStatus(raw);
    if (!status) {
      report('unknown_status', r, raw);
      continue;
    }
    statuses.set(id, status);
  }
  return { statuses, issues, issueCount, rowCount };
}
