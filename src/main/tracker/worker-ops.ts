/**
 * The ExcelJS half of the tracker (B1-B06 layer 2): everything that parses or serializes a workbook.
 * It runs only inside the tracker worker (`worker.ts`), never on the main thread, so a workbook that
 * gets past the zip guard and still exhausts memory or time kills a resource-limited worker, not main.
 *
 * Plain data in, plain (structured-cloneable) data out: the main side does all filesystem work.
 */
import ExcelJS from 'exceljs';
import { extractSheets } from '../watchlist/import/extract';
import { TRACKER_COLUMNS, TRACKER_SHEET_NAME, type TrackerStatus } from './columns';
import type { ExcelRequest, ExcelResponse, ReadOutcome, ModifyOutcome, WorkerWarning } from './worker-protocol';
import {
  addTrackerSheet,
  applyStatusValidation,
  buildTrackerCells,
  ensureColumns,
  findRowById,
  locateTracker,
  newWorkbook,
  readStatusesFrom,
  writeRow,
} from './workbook';

/** Loads `data`; null when it isn't a workbook ExcelJS can read (or has no sheet). */
async function loadWorkbook(data: Uint8Array): Promise<ExcelJS.Workbook | null> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(Buffer.from(data.buffer, data.byteOffset, data.byteLength) as unknown as ExcelJS.Buffer);
  } catch {
    return null;
  }
  // A valid workbook always has a sheet; a zip that isn't a workbook (e.g. a renamed .docx) has none.
  return wb.worksheets.length > 0 ? wb : null;
}

async function read(data: Uint8Array): Promise<ReadOutcome> {
  const wb = await loadWorkbook(data);
  if (!wb) return { status: 'corrupt' };
  const warnings: WorkerWarning[] = [];
  const ts = locateTracker(wb);
  if (!ts) {
    warnings.push({ code: 'no_tracker_sheet', message: 'No tracker table (a "Rozgar ID" column) was found in Tracker.xlsx.' });
    return { status: 'ok', warnings, read: { statuses: new Map(), issues: [], issueCount: 0, rowCount: 0 } };
  }
  const missing = TRACKER_COLUMNS.filter((c) => (c.key === 'rozgarId' || c.key === 'status') && ts.columns[c.key] === undefined);
  if (missing.length > 0) {
    warnings.push({
      code: 'columns_missing',
      message: `Tracker.xlsx has no ${missing.map((c) => `"${c.header}"`).join(' or ')} column, so statuses can't be read.`,
    });
  }
  const result = readStatusesFrom(ts);
  if (result.issueCount > 0) {
    warnings.push({
      code: 'unrecognised_rows',
      message: `${result.issueCount} row(s) in Tracker.xlsx were skipped (no Rozgar ID, or a status Rozgar doesn't know).`,
    });
  }
  return { status: 'ok', warnings, read: result };
}

async function modify(req: Extract<ExcelRequest, { op: 'modify' }>): Promise<ModifyOutcome> {
  const now = new Date(req.nowMs);
  const created = req.data === null;
  let wb: ExcelJS.Workbook;
  if (req.data === null) wb = newWorkbook(now);
  else {
    const loaded = await loadWorkbook(req.data);
    if (!loaded) return { status: 'corrupt' };
    wb = loaded;
  }
  const warnings: WorkerWarning[] = [];
  let ts = locateTracker(wb);
  const sheetAdded = !created && !ts;
  if (!ts) {
    ts = addTrackerSheet(wb, TRACKER_SHEET_NAME);
    if (sheetAdded) {
      warnings.push({
        code: 'sheet_added',
        message: `No tracker table was found in Tracker.xlsx, so Rozgar added a "${ts.sheet.name}" sheet.`,
      });
    }
  }
  const added = ensureColumns(ts);
  if (added.length > 0) warnings.push({ code: 'columns_added', message: `Rozgar added missing tracker columns: ${added.join(', ')}.` });

  let appended = false;
  let row = 0;
  let write = false;
  if (req.mutation.kind === 'append') {
    const r = req.mutation.row;
    const existing = findRowById(ts, r.rozgarId);
    if (existing !== null) row = existing;
    else {
      const { cells, truncated } = buildTrackerCells(r, 'Applied' satisfies TrackerStatus);
      if (truncated.length > 0) {
        const names = TRACKER_COLUMNS.filter((c) => truncated.includes(c.key)).map((c) => c.header);
        warnings.push({ code: 'text_truncated', message: `Text longer than Excel's cell limit was shortened: ${names.join(', ')}.` });
      }
      row = writeRow(ts, cells);
      appended = true;
      write = true;
    }
  }
  const result = { created, appended, row };
  if (!write && added.length === 0 && !created && !sheetAdded) return { status: 'ok', warnings, result, buffer: null };
  applyStatusValidation(ts);
  wb.modified = now;
  const buffer = new Uint8Array(await wb.xlsx.writeBuffer());
  return { status: 'ok', warnings, result, buffer };
}

/** Runs one request. Never throws: an unexpected ExcelJS error is reported as `corrupt`. */
export async function runExcelRequest(req: ExcelRequest): Promise<ExcelResponse> {
  try {
    if (req.op === 'sheets') return await extractSheets(req);
    return req.op === 'read' ? await read(req.data) : await modify(req);
  } catch {
    return { status: 'corrupt' };
  }
}
