/**
 * TrackerService: keeps `Tracker.xlsx` (SYSTEM_DESIGN §2 "Tracker sync", §3.4; SECURITY §4.3).
 *
 * - The folder comes from settings through `getFolder()` (chosen in a native dialog by main), never from
 *   the renderer. The service never creates or re-permissions that folder.
 * - Every operation returns a typed result instead of throwing: `busy` (Excel holds the file),
 *   `numbers_detected` (re-saved as `.numbers`), `corrupt` (backed up, never silently overwritten), ...
 * - Writes are atomic (temp file + rename) and serialized; a file changed by the user between our read
 *   and our write is re-read rather than clobbered.
 * - SQLite stays the source of truth; the spreadsheet is the user's view.
 */
import { basename, join, isAbsolute } from 'node:path';
import { z } from 'zod';
import type { Logger } from '../log/logger';
import { EXCEL_LOCK_FILE_NAME, ROZGAR_ID_RE, TRACKER_FILE_NAME, TRACKER_NUMBERS_NAME } from './columns';
import { ExcelWorkerError, sharedExcelHost, type ExcelHost, type ExcelWorkerOptions } from './excel-host';
import { createNodeTrackerFs, isLockError, type TrackerFileStat, type TrackerFs } from './fs';
import type { ReadResult, TrackerRowData } from './workbook';
import type { ExcelRequest, ExcelResponse } from './worker-protocol';
import { DEFAULT_ZIP_LIMITS, repackTracker, type DroppedContent, type RepackNotes, type ZipLimits } from './zip-guard';

// ---------------------------------------------------------------------------------------------
// Result types
// ---------------------------------------------------------------------------------------------

export type TrackerFailureReason =
  /** No tracker folder chosen yet. */
  | 'not_configured'
  /** The chosen folder no longer exists (or is not a folder). */
  | 'folder_missing'
  /** `Tracker.xlsx` does not exist yet (read-back only; appends create it). */
  | 'not_found'
  /** Another program (usually Excel) has the file open; retried, then given up. */
  | 'busy'
  /** `Tracker.numbers` is newer than `Tracker.xlsx` (or the `.xlsx` is gone): ask for File → Export To → Excel. */
  | 'numbers_detected'
  /** The file can't be read as a workbook; a copy was saved at `backupPath`. Nothing was overwritten. */
  | 'corrupt'
  /** The file is larger than the tracker ever needs; it is not loaded. */
  | 'too_large'
  /** The row passed to `appendApplied` is not valid. */
  | 'invalid_row'
  /** Any other filesystem error (permissions, disk full, ...). */
  | 'io_error';

export type TrackerWarningCode =
  | 'cloud_synced_folder'
  | 'numbers_file_present'
  | 'sheet_added'
  | 'columns_added'
  | 'text_truncated'
  | 'unrecognised_rows'
  | 'no_tracker_sheet'
  | 'columns_missing'
  /** Rozgar's save leaves out content it can't keep safely (comments, images, ...); the original was backed up. */
  | 'content_dropped';

export interface TrackerWarning {
  code: TrackerWarningCode;
  /** User-facing text (no secrets, no job text). */
  message: string;
}

export interface TrackerFailure {
  ok: false;
  reason: TrackerFailureReason;
  message: string;
  /** Full path of Tracker.xlsx, when a folder is configured. */
  path: string | null;
  /** Set for `corrupt`: where the unreadable file was copied. */
  backupPath?: string;
}

export interface TrackerOk<T> {
  ok: true;
  value: T;
  path: string;
  warnings: TrackerWarning[];
}

export type TrackerResult<T> = TrackerOk<T> | TrackerFailure;

export interface AppendAppliedResult {
  /** False when a row with this Rozgar ID already existed (nothing was written). */
  appended: boolean;
  /** 1-based spreadsheet row of the (new or existing) row. */
  row: number;
  /** True when Tracker.xlsx was created by this call. */
  created: boolean;
}

export interface EnsureWorkbookResult {
  created: boolean;
}

export type ReadStatusesResult = ReadResult;

export interface TrackerStatusInfo {
  configured: boolean;
  folder: string | null;
  path: string | null;
  exists: boolean;
  /** Non-blank data rows; null when the file could not be read. */
  rowCount: number | null;
  /** Last successful append or read-back by this service (ISO), null before the first. */
  lastSyncAt: string | null;
  warnings: TrackerWarning[];
  /** Why the file can't be used right now, if it can't. */
  problem: { reason: TrackerFailureReason; message: string; backupPath?: string } | null;
}

/** Input for `appendApplied`. Unknown keys are stripped; only the seven tracker columns are written. */
export const TrackerRowInputSchema = z.object({
  rozgarId: z.string().regex(ROZGAR_ID_RE),
  appliedAt: z.union([z.iso.datetime({ offset: true }), z.iso.date(), z.date()]),
  company: z.string().max(10_000),
  position: z.string().max(10_000),
  jobLink: z.string().max(10_000),
  jobDescription: z.string().max(5_000_000),
});
export type TrackerRowInput = z.input<typeof TrackerRowInputSchema>;

export interface TrackerService {
  /** Creates Tracker.xlsx if it is missing (e.g. right after the user picks a folder). */
  ensureWorkbook(): Promise<TrackerResult<EnsureWorkbookResult>>;
  /** Appends a row with Status = Applied. Idempotent by Rozgar ID. */
  appendApplied(row: TrackerRowInput): Promise<TrackerResult<AppendAppliedResult>>;
  /** Reads Rozgar ID → Status (read-only). Unknown rows/values are reported in `issues`. */
  readStatuses(): Promise<TrackerResult<ReadStatusesResult>>;
  /** For the Settings/Tracker UI. Never throws. */
  getTrackerStatus(): Promise<TrackerStatusInfo>;
}

export interface TrackerServiceDeps {
  /** The tracker folder from settings (`settings.tracker.folder`). */
  getFolder: () => string | null;
  fs?: TrackerFs;
  log?: Logger;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /** Waits between attempts while the file is busy; attempts = length + 1. */
  retryDelaysMs?: readonly number[];
  maxFileBytes?: number;
  /** Zip-bomb limits checked before a workbook is parsed (defaults: `DEFAULT_ZIP_LIMITS`). */
  zipLimits?: ZipLimits;
  platform?: NodeJS.Platform;
  /**
   * Limits of the worker that runs ExcelJS (B1-B06): memory budget, per-request timeout. Defaults:
   * 768 MB, 30 s. A workbook that exceeds them is refused as `too_large`.
   */
  excelWorker?: ExcelWorkerOptions;
}

export const DEFAULT_RETRY_DELAYS_MS = [250, 500, 1000, 2000] as const;
export const DEFAULT_MAX_TRACKER_BYTES = 50 * 1024 * 1024;
const MAX_BACKUPS_PER_DAY = 100;
/** How often an append re-reads after the file changed under it before giving up as busy. */
const MAX_CONCURRENT_EDIT_RETRIES = 3;

const CLOUD_PATH_MARKERS = [
  '/library/mobile documents/',
  '/library/cloudstorage/',
  '/icloud drive/',
  '/dropbox',
  '/onedrive',
  '/google drive',
  '/googledrive',
  '/my drive/',
  '/box/',
  '/box sync/',
  '/pcloud',
  '/sync.com',
];

/** Heuristic: is `folder` inside a cloud-synced directory (iCloud, Dropbox, OneDrive, Google Drive, Box)? */
export function isCloudSyncedPath(folder: string): boolean {
  const p = `${folder.replace(/\\/g, '/').toLowerCase()}/`;
  return CLOUD_PATH_MARKERS.some((m) => p.includes(m));
}

class Failure extends Error {
  constructor(
    readonly reason: TrackerFailureReason,
    message: string,
    readonly backupPath?: string,
  ) {
    super(message);
  }
}

/** The file changed between our read and our write. */
class ConcurrentEdit extends Error {}

const MESSAGES = {
  not_configured: 'Choose a folder for Tracker.xlsx in Settings.',
  folder_missing: 'The tracker folder no longer exists. Choose it again in Settings.',
  not_found: 'Tracker.xlsx was not found in the tracker folder. Rozgar creates it with the next application.',
  busy: 'Tracker.xlsx is open in another program (for example Excel). Close it and try again.',
  numbers_detected:
    'Tracker.xlsx was re-saved as a Numbers file. In Numbers, choose File → Export To → Excel… and save it as Tracker.xlsx in the same folder.',
  corrupt: 'Tracker.xlsx could not be read (it may be damaged or password-protected). Rozgar saved a copy and did not change it.',
  too_large: 'Tracker.xlsx is too large to open safely.',
  invalid_row: 'The application could not be written to the tracker (invalid data).',
  io_error: 'Tracker.xlsx could not be accessed.',
} satisfies Record<TrackerFailureReason, string>;

const SYMLINK_MESSAGE =
  'Tracker.xlsx is a link to another file. Rozgar only uses a regular Tracker.xlsx file; replace the link with the file itself.';

const HARDLINK_MESSAGE =
  'Tracker.xlsx is a hard link to another file. Rozgar only uses a regular Tracker.xlsx file; replace it with a copy of the file.';

const DROPPED_WORDS: Record<DroppedContent, string> = {
  comments: 'comments',
  images: 'images',
  tables: 'table formatting',
  charts: 'charts',
  pivot_tables: 'pivot tables',
  macros: 'macros',
  external_links: 'links to other workbooks',
  other: 'other embedded content',
};

/** What a save of a re-packed workbook loses, in words; null when nothing the user would miss. */
export function describeLoss(notes: RepackNotes): string | null {
  const items = notes.dropped.map((d) => DROPPED_WORDS[d]);
  if (notes.extensionValidations > 0) items.push('dropdown lists that use another sheet (the Status dropdown is re-added)');
  if (notes.droppedDefinedNames > 0) items.push('very large named ranges');
  if (items.length === 0) return null;
  const list = items.length === 1 ? items[0]! : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]!}`;
  return `Rozgar keeps the cells, formatting, sheets and dropdowns of Tracker.xlsx, but not its ${list}.`;
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const localDate = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

export function createTrackerService(deps: TrackerServiceDeps): TrackerService {
  const platform = deps.platform ?? process.platform;
  const fs = deps.fs ?? createNodeTrackerFs(platform);
  const log = deps.log?.child('tracker');
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const delays = deps.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const maxBytes = deps.maxFileBytes ?? DEFAULT_MAX_TRACKER_BYTES;
  const zipLimits = deps.zipLimits ?? DEFAULT_ZIP_LIMITS;
  let host: ExcelHost | null = null;
  const excel = () => (host ??= sharedExcelHost(deps.excelWorker));
  let lastSyncAt: string | null = null;

  // One operation at a time: concurrent appends would otherwise read the same file and lose a row.
  let chain: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  }

  interface Ctx {
    folder: string;
    file: string;
    warnings: TrackerWarning[];
  }

  async function resolveCtx(): Promise<Ctx> {
    const folder = deps.getFolder();
    if (!folder) throw new Failure('not_configured', MESSAGES.not_configured);
    if (!isAbsolute(folder)) throw new Failure('folder_missing', MESSAGES.folder_missing);
    const st = await fsCall(() => fs.stat(folder));
    if (!st?.isDirectory) throw new Failure('folder_missing', MESSAGES.folder_missing);
    const warnings: TrackerWarning[] = [];
    if (isCloudSyncedPath(folder)) {
      warnings.push({
        code: 'cloud_synced_folder',
        message: 'The tracker folder looks like it is synced to a cloud drive. Tracker.xlsx is not encrypted.',
      });
    }
    return { folder, file: join(folder, TRACKER_FILE_NAME), warnings };
  }

  /** Runs an fs call, mapping unexpected errors to `io_error` (lock errors pass through for retry). */
  async function fsCall<T>(op: () => Promise<T>): Promise<T> {
    try {
      return await op();
    } catch (err) {
      if (err instanceof Failure || err instanceof ConcurrentEdit || isLockError(err, platform)) throw err;
      if ((err as NodeJS.ErrnoException).code === 'EMLINK') throw new Failure('io_error', HARDLINK_MESSAGE);
      log?.warn('tracker file error', { code: (err as NodeJS.ErrnoException).code ?? 'unknown' });
      throw new Failure('io_error', MESSAGES.io_error);
    }
  }

  /** Retries `op` while the file is locked (optionally also while Excel's `~$` owner file exists). */
  async function withRetry<T>(ctx: Ctx, op: () => Promise<T>, opts: { excelOwnerFileIsLock: boolean }): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        if (opts.excelOwnerFileIsLock && (await fsCall(() => fs.stat(join(ctx.folder, EXCEL_LOCK_FILE_NAME))))) {
          throw Object.assign(new Error('excel owner file present'), { code: 'ELOCKED' });
        }
        return await fsCall(op);
      } catch (err) {
        if (!isLockError(err, platform)) throw err;
        const delay = delays[attempt];
        if (delay === undefined) {
          log?.warn('tracker busy', { attempts: attempt + 1 });
          throw new Failure('busy', MESSAGES.busy);
        }
        await sleep(delay);
      }
    }
  }

  /** `numbers_detected` when the `.numbers` copy is the one the user is editing. */
  async function checkNumbers(ctx: Ctx, xlsx: TrackerFileStat | null): Promise<void> {
    const numbers = await fsCall(() => fs.stat(join(ctx.folder, TRACKER_NUMBERS_NAME)));
    if (!numbers) return;
    if (!xlsx || numbers.mtimeMs > xlsx.mtimeMs) throw new Failure('numbers_detected', MESSAGES.numbers_detected);
    ctx.warnings.push({
      code: 'numbers_file_present',
      message: 'Tracker.numbers is next to Tracker.xlsx. Rozgar only reads and writes Tracker.xlsx.',
    });
  }

  /** Copies an unreadable file to `Tracker.backup-<date>[-n].xlsx`, reusing an identical copy. */
  async function backUp(ctx: Ctx, data: Buffer): Promise<string> {
    const base = `Tracker.backup-${localDate(now())}`;
    for (let n = 1; n <= MAX_BACKUPS_PER_DAY; n++) {
      const dest = join(ctx.folder, `${base}${n === 1 ? '' : `-${n}`}.xlsx`);
      const existing = await fsCall(() => fs.stat(dest));
      if (existing) {
        if (existing.size === data.length && (await fsCall(() => fs.readFile(dest))).equals(data)) return dest;
        continue;
      }
      try {
        // The bytes we already read, never a copy from the path: no link is followed (B1-B07).
        await fs.writeFileExclusive(dest, data);
        return dest;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
        if (isLockError(err, platform)) throw err;
        throw new Failure('io_error', MESSAGES.io_error);
      }
    }
    throw new Failure('io_error', MESSAGES.io_error);
  }

  interface Loaded {
    /** The file as read (only ever backed up, never parsed). */
    data: Buffer;
    /** The canonical workbook the guard built from it: the only bytes ExcelJS sees (B1-RA2-01). */
    canonical: Buffer;
    notes: RepackNotes;
    stat: TrackerFileStat;
  }

  /** Reads and checks the existing file (no parsing here), or returns null when it doesn't exist. */
  async function load(ctx: Ctx, stat: TrackerFileStat | null): Promise<Loaded | null> {
    if (!stat) return null;
    // A linked Tracker.xlsx is never read, written or backed up: its target could be any file (B1-B07).
    if (stat.isSymlink) throw new Failure('io_error', SYMLINK_MESSAGE);
    if (!stat.isFile) throw new Failure('corrupt', MESSAGES.corrupt);
    // Nor a hard-linked one: the other name could be any file of the user's (B1-RA06).
    if (platform !== 'win32' && (stat.nlink ?? 1) > 1) throw new Failure('io_error', HARDLINK_MESSAGE);
    if (stat.size > maxBytes) throw new Failure('too_large', MESSAGES.too_large);
    // A link swapped in after the check fails to open (O_NOFOLLOW: ELOOP; a hard link: EMLINK).
    const data = await withRetry(ctx, () => fs.readFile(ctx.file), { excelOwnerFileIsLock: false });
    if (data.length > maxBytes) throw new Failure('too_large', MESSAGES.too_large);
    if (data.length === 0) await corrupt(ctx, data);
    // Guard and re-pack before ExcelJS sees anything (B1-B06 layer 1): ExcelJS gets the guard's canonical copy.
    const packed = await repackTracker(data, zipLimits);
    if (!packed.ok) {
      if (packed.reason === 'too_large') {
        log?.warn('tracker refused: inflates too much', { bytes: data.length });
        throw new Failure('too_large', MESSAGES.too_large);
      }
      return corrupt(ctx, data);
    }
    return { data, canonical: packed.data, notes: packed.notes, stat };
  }

  /** Backs up an unreadable file and fails with `corrupt`. */
  async function corrupt(ctx: Ctx, data: Buffer): Promise<never> {
    const backupPath = await backUp(ctx, data);
    log?.warn('tracker unreadable; backed up', { bytes: data.length });
    throw new Failure('corrupt', MESSAGES.corrupt, backupPath);
  }

  /** Runs ExcelJS in the worker (B1-B06 layer 2); out of memory / timeout → `too_large`. */
  async function inWorker(request: ExcelRequest): Promise<ExcelResponse> {
    try {
      return await excel().run(request);
    } catch (err) {
      const kind = err instanceof ExcelWorkerError ? err.kind : 'crashed';
      if (kind === 'out_of_memory' || kind === 'timeout') {
        log?.warn('tracker refused: workbook exceeds worker limits', { kind });
        throw new Failure('too_large', MESSAGES.too_large);
      }
      log?.error('tracker worker failed', { kind });
      throw new Failure('io_error', MESSAGES.io_error);
    }
  }

  async function save(ctx: Ctx, buffer: Uint8Array, readStat: TrackerFileStat | null): Promise<void> {
    await withRetry(
      ctx,
      async () => {
        const current = await fs.stat(ctx.file);
        const changed = readStat
          ? !current || current.mtimeMs !== readStat.mtimeMs || current.size !== readStat.size
          : current !== null;
        if (changed) throw new ConcurrentEdit();
        await fs.writeFileAtomic(ctx.file, buffer);
      },
      { excelOwnerFileIsLock: true },
    );
  }

  function toFailure(err: unknown, path: string | null): TrackerFailure {
    if (err instanceof Failure) {
      const f: TrackerFailure = { ok: false, reason: err.reason, message: err.message, path };
      if (err.backupPath) f.backupPath = err.backupPath;
      return f;
    }
    log?.error('tracker operation failed', { error: err instanceof Error ? err.name : 'unknown' });
    return { ok: false, reason: 'io_error', message: MESSAGES.io_error, path };
  }

  function currentPath(): string | null {
    const folder = deps.getFolder();
    return folder && isAbsolute(folder) ? join(folder, TRACKER_FILE_NAME) : null;
  }

  async function run<T>(fn: (ctx: Ctx) => Promise<T>): Promise<TrackerResult<T>> {
    try {
      const ctx = await resolveCtx();
      const value = await fn(ctx);
      return { ok: true, value, path: ctx.file, warnings: ctx.warnings };
    } catch (err) {
      return toFailure(err, currentPath());
    }
  }

  type Mutation = Extract<ExcelRequest, { op: 'modify' }>['mutation'];
  type ModifyResult = { created: boolean; appended: boolean; row: number };

  /** Load (or create), apply `mutation` in the worker, save; re-run if the file changed meanwhile. */
  async function modify(ctx: Ctx, mutation: Mutation): Promise<ModifyResult> {
    for (let attempt = 0; ; attempt++) {
      const baseWarnings = ctx.warnings.slice();
      const stat = await fsCall(() => fs.stat(ctx.file));
      await checkNumbers(ctx, stat);
      const loaded = await load(ctx, stat);
      const out = await inWorker({ op: 'modify', data: loaded ? new Uint8Array(loaded.canonical) : null, nowMs: now().getTime(), mutation });
      if (out.status === 'corrupt' || !('result' in out)) {
        if (loaded) await corrupt(ctx, loaded.data);
        throw new Failure('io_error', MESSAGES.io_error);
      }
      ctx.warnings.push(...out.warnings);
      if (!out.buffer) return out.result;
      const loss = loaded ? describeLoss(loaded.notes) : null;
      if (loaded && loss) {
        // The save leaves out content the user made: keep the original next to it first.
        const backupPath = await backUp(ctx, loaded.data);
        ctx.warnings.push({ code: 'content_dropped', message: `${loss} A copy of the file before this change was saved as ${basename(backupPath)}.` });
        log?.warn('tracker save drops content; original backed up', { dropped: loaded.notes.dropped.length });
      }
      try {
        await save(ctx, out.buffer, loaded?.stat ?? null);
        return out.result;
      } catch (err) {
        if (!(err instanceof ConcurrentEdit)) throw err;
        if (attempt + 1 >= MAX_CONCURRENT_EDIT_RETRIES) throw new Failure('busy', MESSAGES.busy);
        ctx.warnings = baseWarnings;
        log?.info('tracker changed during write; re-reading');
      }
    }
  }

  return {
    ensureWorkbook: () =>
      serial(() =>
        run(async (ctx) => {
          const { created } = await modify(ctx, { kind: 'ensure' });
          if (created) log?.info('tracker created');
          return { created };
        }),
      ),

    appendApplied: (input) =>
      serial(async () => {
        const parsed = TrackerRowInputSchema.safeParse(input);
        if (!parsed.success) return toFailure(new Failure('invalid_row', MESSAGES.invalid_row), currentPath());
        // Only the named fields go further (the whitelist; SECURITY §4.3).
        const { rozgarId, appliedAt, company, position, jobLink, jobDescription } = parsed.data;
        const row: TrackerRowData = { rozgarId, appliedAt, company, position, jobLink, jobDescription };
        const result = await run(async (ctx): Promise<AppendAppliedResult> => {
          const { appended, row: r, created } = await modify(ctx, { kind: 'append', row });
          return { appended, row: r, created };
        });
        if (result.ok) {
          lastSyncAt = now().toISOString();
          log?.info('tracker append', { appended: result.value.appended, created: result.value.created });
        } else {
          log?.warn('tracker append failed', { reason: result.reason });
        }
        return result;
      }),

    readStatuses: () =>
      serial(async () => {
        const result = await run(async (ctx) => readOnly(ctx));
        if (result.ok) {
          lastSyncAt = now().toISOString();
          log?.info('tracker read', { rows: result.value.rowCount, statuses: result.value.statuses.size, issues: result.value.issueCount });
        } else {
          log?.warn('tracker read failed', { reason: result.reason });
        }
        return result;
      }),

    getTrackerStatus: () =>
      serial(async () => {
        const folder = deps.getFolder();
        const info: TrackerStatusInfo = {
          configured: !!folder,
          folder: folder ?? null,
          path: currentPath(),
          exists: false,
          rowCount: null,
          lastSyncAt,
          warnings: [],
          problem: null,
        };
        const result = await run(async (ctx) => {
          info.exists = (await fsCall(() => fs.stat(ctx.file))) !== null;
          return readOnly(ctx);
        });
        if (result.ok) {
          info.rowCount = result.value.rowCount;
          info.warnings = result.warnings;
        } else {
          info.problem = { reason: result.reason, message: result.message };
          if (result.backupPath) info.problem.backupPath = result.backupPath;
        }
        return info;
      }),
  };

  /** Read-back: never writes Tracker.xlsx (a corrupt file is only copied). */
  async function readOnly(ctx: Ctx): Promise<ReadStatusesResult> {
    const stat = await fsCall(() => fs.stat(ctx.file));
    await checkNumbers(ctx, stat);
    if (!stat) throw new Failure('not_found', MESSAGES.not_found);
    const loaded = await load(ctx, stat);
    if (!loaded) throw new Failure('not_found', MESSAGES.not_found);
    const out = await inWorker({ op: 'read', data: new Uint8Array(loaded.canonical) });
    if (out.status === 'corrupt' || !('read' in out)) return corrupt(ctx, loaded.data);
    ctx.warnings.push(...out.warnings);
    return out.read;
  }
}
