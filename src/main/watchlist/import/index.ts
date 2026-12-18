/**
 * The company-watchlist import (M5-1): pick a spreadsheet, preview, then commit.
 *
 * - **Pick**: main reads the file the user chose in its own open dialog (never a path from the
 *   renderer), checks size (≤ 25 MB) and type by magic bytes (`.xlsx` = a zip; `.csv` / `.tsv` = UTF-8
 *   text), runs an `.xlsx` through the tracker's zip guard (re-pack, budgets) and extracts every sheet
 *   in the tracker's ExcelJS worker process (B2-02), never on the main thread. Then parse, classify and
 *   dedupe (`parse.ts`, `plan.ts`) and keep the plan in memory under a random token: one pending import
 *   at a time, dropped after 30 minutes or at the next pick. Only the file's base name is ever returned
 *   or logged.
 * - **Commit**: one DB transaction. An `import_batch` row, then each planned company is inserted
 *   (`discoveredVia 'import'`, `importBatchId`) or merged into the registry company it matches (fills
 *   only empty fields; `discoveredVia`, `enabled` and the archived state are never changed). API boards
 *   are `board` mode; pages `page` mode; review rows the user ticked are `page` + `needs_review` with
 *   their reason; "not verified" rows are switched off unless `includeOff`.
 *   The import **bypasses the per-run growth budget** (`IMPORT_BYPASSES_GROWTH_BUDGET` in
 *   `discovery/registry.ts`): the user confirmed every row.
 */
import { randomBytes } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { basename, extname } from 'node:path';
import { isNotNull } from 'drizzle-orm';
import {
  IMPORT_MAX_SHEETS,
  ImportFileNameSchema,
  type ImportCommitRequest,
  type ImportPreview,
  type WatchlistImportResult,
} from '../../../shared/contracts';
import type { RozgarOrm } from '../../db/client';
import { company } from '../../db/schema';
import type { Logger } from '../../log/logger';
import type { CompanyRepo, ImportBatchRepo } from '../../repos';
import { ExcelWorkerError, sharedExcelHost, type ExcelHost, type ExcelWorkerOptions } from '../../tracker/excel-host';
import { repackTracker, DEFAULT_ZIP_LIMITS, type ZipLimits } from '../../tracker/zip-guard';
import type { RawSheet, SheetsLimits } from './extract-types';
import { IMPORT_MAX_DATA_ROWS, ImportTooLargeError, parseSheets } from './parse';
import { knownId, pageKey, planImport, previewOf, type ImportPlan, type PlannedEntry, type RegistryLookup } from './plan';

export { classifyCareersUrl } from '../../sources/board-slug';
export { parseSheets, IMPORT_MAX_DATA_ROWS } from './parse';
export { planImport, previewOf, pageKey } from './plan';

/** Largest file an import reads. */
export const IMPORT_MAX_FILE_BYTES = 25 * 1024 * 1024;
/** A pending import is dropped after this long. */
export const IMPORT_PENDING_TTL_MS = 30 * 60 * 1000;
export const IMPORT_MAX_CELL_CHARS = 2000;
/** Header rows allowed per sheet on top of the data-row cap (worker-side ceiling). */
const HEADER_SLACK_PER_SHEET = 5;

export const IMPORT_SHEET_LIMITS: SheetsLimits = Object.freeze({
  maxSheets: IMPORT_MAX_SHEETS,
  // The parser enforces the 60,000 data rows over the sheets it reads; the worker stops a file that
  // could never fit (every sheet a full copy, e.g. All + per-province) well before ExcelJS memory matters.
  maxRows: IMPORT_MAX_DATA_ROWS * 2 + IMPORT_MAX_SHEETS * HEADER_SLACK_PER_SHEET,
  maxColumns: 64,
  maxCellChars: IMPORT_MAX_CELL_CHARS,
});

/** Zip-guard budgets for an import workbook (the tracker's, with room for 2 x 60,000 rows of ~15 columns). */
export const IMPORT_ZIP_LIMITS: ZipLimits = Object.freeze({
  ...DEFAULT_ZIP_LIMITS,
  maxRows: IMPORT_SHEET_LIMITS.maxRows,
  maxCells: 2_000_000,
  maxColumns: 64,
  maxSharedStrings: 2_000_000,
});

export type ImportFailure = 'wrong_type' | 'too_big' | 'too_large' | 'corrupt' | 'no_companies' | 'unavailable' | 'expired';

/** Why an import failed, with a message for the user (no path, no file content). */
export class ImportError extends Error {
  constructor(
    readonly kind: ImportFailure,
    message: string,
  ) {
    super(message);
    this.name = 'ImportError';
  }
}

const MESSAGES: Record<ImportFailure, string> = {
  wrong_type: 'Choose an Excel workbook (.xlsx) or a CSV / TSV file.',
  too_big: 'That file is larger than 25 MB.',
  too_large: `That spreadsheet is too big to import (at most ${IMPORT_MAX_DATA_ROWS.toLocaleString('en-CA')} rows and ${IMPORT_MAX_SHEETS} sheets).`,
  corrupt: 'Rozgar could not read that spreadsheet.',
  no_companies: 'No sheet in that file has a company name column and a careers link or website column.',
  unavailable: 'Rozgar could not read that spreadsheet right now. Try again.',
  expired: 'That import preview has expired. Choose the file again.',
};

const fail = (kind: ImportFailure): ImportError => new ImportError(kind, MESSAGES[kind]);

export type ImportFileKind = 'xlsx' | 'csv' | 'tsv';

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];

/** The file kind from its extension, confirmed by its first bytes; throws `wrong_type`. */
export function sniffImportFile(fileName: string, data: Uint8Array): ImportFileKind {
  const ext = extname(fileName).toLowerCase();
  const isZip = data.length >= 4 && ZIP_MAGIC.every((b, i) => data[i] === b);
  if (ext === '.xlsx') {
    if (!isZip) throw fail('wrong_type');
    return 'xlsx';
  }
  if (ext === '.csv' || ext === '.tsv') {
    if (isZip) throw fail('wrong_type');
    // Text only: a NUL byte anywhere means a binary file (an old .xls, a PDF with binary streams, …).
    // B5-B06: the whole file is checked (not only its head), so the file is refused, never stored with a NUL.
    if (data.includes(0)) throw fail('wrong_type');
    const head = data.subarray(0, 64 * 1024);
    if (/^%PDF-/.test(String.fromCharCode(...head.subarray(0, 5)))) throw fail('wrong_type');
    return ext === '.csv' ? 'csv' : 'tsv';
  }
  throw fail('wrong_type');
}

export interface ImporterDeps {
  orm: RozgarOrm;
  companies: CompanyRepo;
  imports: ImportBatchRepo;
  log?: Logger;
  /** The ExcelJS worker (Electron main passes the utility-process forker). */
  excelWorker?: ExcelWorkerOptions;
  /** Test seam: the extraction host (default: the shared tracker host for `excelWorker`). */
  excelHost?: ExcelHost;
  now?: () => number;
  /** Test seam: the token generator. */
  newToken?: () => string;
}

interface Pending {
  token: string;
  fileName: string;
  plan: ImportPlan;
  createdAt: number;
}

export interface WatchlistImporter {
  /** Reads, parses and plans `path`; the pending import replaces any earlier one. */
  preview(path: string): Promise<ImportPreview>;
  /** Plans already-extracted sheets (the dry run and tests use this; no file, no worker). */
  previewSheets(fileName: string, sheets: readonly RawSheet[]): ImportPreview;
  commit(request: ImportCommitRequest): WatchlistImportResult;
  /** Drops the pending import (if any). */
  discard(): void;
}

/** The extracted sheets of a file's bytes (zip guard + ExcelJS worker). */
export async function extractImportSheets(fileName: string, data: Uint8Array, host: ExcelHost): Promise<RawSheet[]> {
  const kind = sniffImportFile(fileName, data);
  let payload: Uint8Array = data;
  if (kind === 'xlsx') {
    const packed = await repackTracker(Buffer.from(data.buffer, data.byteOffset, data.byteLength), IMPORT_ZIP_LIMITS);
    if (!packed.ok) throw fail(packed.reason === 'too_large' ? 'too_large' : 'corrupt');
    payload = new Uint8Array(packed.data.buffer, packed.data.byteOffset, packed.data.byteLength);
  }
  let out;
  try {
    out = await host.run({ op: 'sheets', kind, data: payload, limits: IMPORT_SHEET_LIMITS });
  } catch (err) {
    if (err instanceof ExcelWorkerError) throw fail(err.kind === 'out_of_memory' ? 'too_large' : 'unavailable');
    throw err;
  }
  if (!('sheets' in out)) throw fail(out.status === 'too_large' ? 'too_large' : 'corrupt');
  return out.sheets;
}

/** Registry lookups over the live DB (page URLs are compared by `pageKey`). */
export function registryLookup(orm: RozgarOrm, companies: CompanyRepo): RegistryLookup {
  let pages: Map<string, number> | null = null;
  const pageIndex = () => {
    if (pages) return pages;
    pages = new Map();
    for (const r of orm.select({ id: company.id, url: company.careersUrl }).from(company).where(isNotNull(company.careersUrl)).all()) {
      const key = r.url === null ? null : pageKey(r.url);
      if (key !== null && !pages.has(key)) pages.set(key, r.id);
    }
    return pages;
  };
  return {
    board: (ats, slug) => companies.findBoard(ats, slug)?.id ?? null,
    page: (key) => pageIndex().get(key) ?? null,
    employer: (nameKey) => companies.findEmployer(nameKey)?.id ?? null,
  };
}

export function createWatchlistImporter(deps: ImporterDeps): WatchlistImporter {
  const now = deps.now ?? Date.now;
  const newToken = deps.newToken ?? (() => randomBytes(24).toString('base64url'));
  const host = (): ExcelHost => deps.excelHost ?? sharedExcelHost({ timeoutMs: 60_000, ...deps.excelWorker });
  let pending: Pending | null = null;

  function previewSheets(fileName: string, sheets: readonly RawSheet[]): ImportPreview {
    pending = null;
    const name = ImportFileNameSchema.safeParse(basename(fileName).slice(0, 255));
    let parsed;
    try {
      parsed = parseSheets(sheets);
    } catch (err) {
      if (err instanceof ImportTooLargeError) throw fail('too_large');
      throw err;
    }
    if (parsed.sheetsRead.length === 0) throw fail('no_companies');
    const plan = planImport(parsed.rows);
    const parts = previewOf(plan, registryLookup(deps.orm, deps.companies));
    const token = newToken();
    const safeName = name.success ? name.data : 'import';
    pending = { token, fileName: safeName, plan, createdAt: now() };
    deps.log?.info('watchlist import previewed', {
      sheets: parsed.sheetsRead.length,
      rows: plan.totalRows,
      boards: plan.boards.length,
      pages: plan.pages.length,
      review: plan.review.length,
      off: parts.offRows,
    });
    return {
      token,
      fileName: safeName,
      sheetsRead: parsed.sheetsRead.slice(0, IMPORT_MAX_SHEETS),
      totalRows: plan.totalRows,
      distinctLinks: plan.distinctLinks,
      ...parts,
    };
  }

  async function preview(path: string): Promise<ImportPreview> {
    pending = null;
    const fileName = basename(path);
    let data: Uint8Array;
    try {
      const st = await fsp.stat(path);
      if (!st.isFile()) throw fail('wrong_type');
      if (st.size > IMPORT_MAX_FILE_BYTES) throw fail('too_big');
      // Extension first: never read a file of a type the import does not take.
      const ext = extname(fileName).toLowerCase();
      if (ext !== '.xlsx' && ext !== '.csv' && ext !== '.tsv') throw fail('wrong_type');
      data = await fsp.readFile(path);
    } catch (err) {
      if (err instanceof ImportError) throw err;
      throw fail('corrupt');
    }
    if (data.byteLength > IMPORT_MAX_FILE_BYTES) throw fail('too_big');
    const sheets = await extractImportSheets(fileName, data, host());
    return previewSheets(fileName, sheets);
  }

  function commit(request: ImportCommitRequest): WatchlistImportResult {
    const p = pending;
    if (!p || p.token !== request.token) throw fail('expired');
    if (now() - p.createdAt > IMPORT_PENDING_TTL_MS) {
      pending = null;
      throw fail('expired');
    }
    const ticked = new Set(request.includeRowIds);
    let added = 0;
    let merged = 0;
    let skipped = p.plan.duplicates;
    let off = 0;
    let batchId = 0;
    deps.orm.transaction(() => {
      batchId = deps.imports.create({ fileName: p.fileName, counts: {} });
      const lookup = registryLookup(deps.orm, deps.companies);

      const mergeInto = (id: number, e: PlannedEntry): void => {
        const existing = deps.companies.get(id);
        // Importing a company the user removed from the watchlist is the user asking for it back.
        if (existing && existing.removedAt !== null) deps.companies.updateWatch(id, { removedAt: null, enabled: true });
        deps.companies.fillEmpty(id, {
          careersUrl: e.careersUrl,
          website: e.website,
          province: e.province,
          city: e.city,
          linkTypeHint: e.linkTypeHint,
          ...(e.kind === 'board' ? { boardRef: e.boardRef } : {}),
        });
        // An old slug-less employer (watch mode 'board' by default, never polled) that now has a
        // careers link is watched as a page; its on/off switch and archived state stay as they were.
        const after = deps.companies.get(id);
        if (existing && after && after.boardSlug === null && after.watchMode === 'board' && after.careersUrl !== null) {
          deps.companies.updateWatch(id, {
            watchMode: 'page',
            ...(e.kind === 'review' ? { watchStatus: 'needs_review' as const, watchStatusReason: e.reason } : {}),
          });
        }
        merged++;
      };

      const insert = (e: PlannedEntry, enabled: boolean): void => {
        const id = deps.companies.insertWatched({
          name: e.name,
          atsType: e.kind === 'board' ? e.atsType : 'other',
          ...(e.kind === 'board' ? { boardSlug: e.boardSlug, boardRef: e.boardRef } : {}),
          watchMode: e.kind === 'board' ? 'board' : 'page',
          careersUrl: e.careersUrl,
          website: e.website,
          province: e.province,
          city: e.city,
          linkTypeHint: e.linkTypeHint,
          enabled,
          watchStatus: e.kind === 'review' ? 'needs_review' : 'ok',
          watchStatusReason: e.kind === 'review' ? e.reason : null,
          importBatchId: batchId,
          discoveredVia: 'import',
        });
        if (id !== null) {
          added++;
          if (!enabled) off++;
          return;
        }
        // Lost a race with a unique index (same board / slug-less name key): merge instead.
        const again = knownId(e, lookup);
        if (again !== null) mergeInto(again, e);
        else skipped++;
      };

      for (const e of [...p.plan.boards, ...p.plan.pages, ...p.plan.review]) {
        if (e.kind === 'review' && !ticked.has(e.rowId)) {
          skipped += e.rows.length;
          continue;
        }
        const id = knownId(e, lookup);
        if (id !== null) mergeInto(id, e);
        else insert(e, !e.off || request.includeOff);
      }
      deps.imports.setCounts(batchId, { added, merged, skipped, off });
    });
    pending = null;
    deps.log?.info('watchlist import committed', { added, merged, skipped, off });
    return { batchId, added, merged, skipped, off };
  }

  return {
    preview,
    previewSheets,
    commit,
    discard() {
      pending = null;
    },
  };
}
