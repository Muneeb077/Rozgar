/**
 * Tracker.xlsx guard (B1-B06, B1-RA2-01…04), layer 1 of 2 (layer 2: ExcelJS only ever runs in a
 * resource-limited worker, `excel-host.ts`).
 *
 * Normalize, then parse: the guard does not just inspect the user's file, it **re-packs** it. It reads
 * the zip itself, checks every entry, inflates each one once (streaming, counting bytes), scans the
 * parts ExcelJS turns into object models, and writes a new, canonical workbook in memory from the
 * whitelisted parts only. ExcelJS is handed that buffer and never sees a byte the guard didn't check:
 * part names, the zip structure and the relationships are the guard's own.
 *
 * Refused (`too_large`: not loaded, not backed up), when:
 * - an entry's local-header name differs from its central-directory name, a name has an empty, `.` or
 *   `..` segment, a backslash, a leading `/` or a control character, carries an Info-ZIP Unicode Path
 *   field, or appears twice (also case-insensitively, as OPC part names are);
 * - a name ExcelJS would parse as a worksheet / comments / table part under a disguise
 *   (`evil/xl/worksheets/sheet1.xml`, `…sheet1.xml.bak`);
 * - the archive has more than `maxEntries` entries or inflates to more than `maxTotalBytes`, a large
 *   entry inflates more than `maxRatio` times its compressed size, or a part exceeds its own size cap;
 * - the worksheets hold more than `maxRows` rows or `maxCells` cells, a cell / merge lies beyond row
 *   `maxRows` or column `maxColumns`, there are more than `maxMerges` merges, or the merged area
 *   (ExcelJS materializes every merged cell) pushes the cell count over `maxCells`;
 * - data validations (expanded per cell) cover more than `maxValidationCells` cells *after* their rows
 *   are clipped (below), or a defined name over budget can't be clipped below it;
 * - `xl/styles.xml` has more than `maxStyleRecords` xf / numFmt / font / fill / border / dxf / … records;
 * - the worksheets' elements outside `<sheetData>` cost more than `maxSheetElements` objects, every
 *   column a `<col min max>` span reaches counted (B1-RC02);
 * - a shared or inline string has more than `maxRunsPerString` rich-text runs or `maxStringChars`
 *   characters, there are more than `maxSharedStrings` shared strings, or the cells referencing shared
 *   strings would materialize more than `maxRunReferences` runs / `maxTextReferenceChars` characters;
 * - a part has a DOCTYPE / other declaration, a NUL byte, or a reference the guard can't parse strictly.
 * Anything it can't read as a zip / XML (ZIP64, unknown compression, truncated records, mismatched end
 * tags, an EOCD that hides records) is `corrupt`.
 *
 * Copied (scanned, possibly rewritten): `xl/workbook.xml`, `xl/worksheets/sheet<N>.xml` (renumbered in
 * workbook order), `xl/sharedStrings.xml`, `xl/styles.xml`, `xl/theme/theme<N>.xml`, `docProps/core.xml`,
 * `docProps/app.xml`. Rebuilt from parsed records: `[Content_Types].xml`, `_rels/.rels`, the workbook
 * rels (sheets, styles, strings, themes only) and the sheet rels (external hyperlinks only). Rewritten
 * canonically (B1-RC01): every `<row>` and `<c>` in `<sheetData>`, from what ExcelJS reads in them
 * (decoded `t`, `parseInt` `s` and shared-string index, the counted address; see `canonicalCell`), so the
 * budgets are charged on exactly what ExcelJS builds; anything else in `<sheetData>` is dropped; an
 * index with no shared string is `corrupt` (ExcelJS fails on it). Also rewritten:
 * data-validation ranges are clipped to the sheet's used rows + 1,000 (a whole-column Status dropdown
 * is normal, B1-RA2-03); a defined name over budget is clipped the same way when it is a single range,
 * otherwise dropped; references to dropped parts (`<drawing>`, `<tableParts>`, …) are removed.
 * Everything else (comments, images, tables, charts, pivots, macros, …) is dropped and reported in
 * `notes`, so the service can warn before a save loses it. Excel 2010+ `x14:dataValidation`s are passed
 * through untouched (ExcelJS ignores them; B1-RA2-04) and counted in `notes`.
 */
import { promisify } from 'node:util';
import { crc32, createDeflateRaw, createInflateRaw, deflateRaw as deflateRawCb } from 'node:zlib';
import { attributes, Corrupt, NO_HANDLER, rawOf, startTag, textOf, TooLarge, XmlRewriter, type Action, type TagHandler } from './xml-scan';

const deflateRaw = promisify(deflateRawCb);

export interface ZipLimits {
  maxEntries: number;
  maxTotalBytes: number;
  maxRatio: number;
  ratioMinBytes: number;
  /** Rows in all worksheets, and the highest row number any cell or merge may use. */
  maxRows: number;
  /** Cells (plus merged cells) in all worksheets; also the cap for defined-name areas. */
  maxCells: number;
  /** Highest column number (1-based) a cell or merge may use (default 50, column AX). */
  maxColumns?: number;
  /** `<mergeCell>` elements in all worksheets (default 1,000; ExcelJS checks each against all others). */
  maxMerges?: number;
  /** `<si>` entries in xl/sharedStrings.xml (default: `maxCells`). */
  maxSharedStrings?: number;
  /** Cells covered by data validations after clipping (default 2 × `maxCells`). */
  maxValidationCells?: number;
  /** Records of each kind in xl/styles.xml (default 10,000). */
  maxStyleRecords?: number;
  /** Rich-text runs in one shared or inline string (default 256). */
  maxRunsPerString?: number;
  /** Characters in one shared string (default 32,767, Excel's cell limit). */
  maxStringChars?: number;
  /** Runs materialized by all string cells, each shared-string reference charged in full (default 1 M). */
  maxRunReferences?: number;
  /** Characters of shared strings summed over every cell that references one (default: `maxTotalBytes`). */
  maxTextReferenceChars?: number;
  /**
   * Objects ExcelJS builds from worksheet elements outside `<sheetData>`, in all worksheets (B1-RC02):
   * every column a `<col min max>` span reaches (ExcelJS creates a Column for each one, and for every
   * gap before it), plus one per other element (merges, validations, conditional formats, hyperlinks,
   * breaks, …). Default 200,000: a dozen sheets that hide all unused columns.
   */
  maxSheetElements?: number;
}

export const DEFAULT_ZIP_LIMITS: ZipLimits = Object.freeze({
  maxEntries: 10_000,
  maxTotalBytes: 100 * 1024 * 1024,
  maxRatio: 100,
  ratioMinBytes: 1024 * 1024,
  // Years of applications at 15–25 a day stay far below these.
  maxRows: 50_000,
  maxCells: 500_000,
  maxColumns: 50,
  maxMerges: 1_000,
  maxSharedStrings: 500_000,
  maxValidationCells: 1_000_000,
  maxStyleRecords: 10_000,
  maxRunsPerString: 256,
  maxStringChars: 32_767,
  maxRunReferences: 1_000_000,
  maxTextReferenceChars: 100 * 1024 * 1024,
  maxSheetElements: 200_000,
});

export type ZipCheck = { ok: true } | { ok: false; reason: 'too_large' | 'corrupt' };

/** Kinds of content the re-pack leaves out that a user would miss (benign parts aren't reported). */
export type DroppedContent = 'comments' | 'images' | 'tables' | 'charts' | 'pivot_tables' | 'macros' | 'external_links' | 'other';

export interface RepackNotes {
  /** Kinds of parts that were dropped, each once, in a fixed order. */
  dropped: DroppedContent[];
  /** Defined names left out because they were over budget and not a single clippable range. */
  droppedDefinedNames: number;
  /** Excel 2010+ (`x14:`) data validations: ExcelJS ignores them, so a save loses them. */
  extensionValidations: number;
  /** Data-validation ranges (and defined names) shortened to the used rows + headroom. */
  clippedRanges: number;
}

/**
 * How ExcelJS reads a canonical cell (`Enums.ValueType`): `empty` cells (no value, no style) are not
 * created at all, `null` ones are styled blanks. Dates are `number` here (the guard ignores styles).
 */
export type CellKind = 'empty' | 'null' | 'number' | 'string' | 'richText' | 'boolean' | 'error' | 'formula';

/** What the canonical workbook costs ExcelJS, as charged against the budgets (for tests and logs). */
export interface RepackUsage {
  /** `<c>` elements in all worksheets (plus merged cells). */
  cells: number;
  /** Each canonical `<c>`, by what ExcelJS makes of it. */
  cellKinds: Record<CellKind, number>;
  runReferences: number;
  textReferenceChars: number;
  /** Column objects ExcelJS creates from `<col>` spans, summed over the worksheets. */
  columns: number;
  sheetElements: number;
}

export type RepackResult = { ok: true; data: Buffer; notes: RepackNotes; usage: RepackUsage } | { ok: false; reason: 'too_large' | 'corrupt' };

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;
const EOCD_MIN = 22;
const MAX_COMMENT = 0xffff;
/** Excel's limits; ExcelJS throws above 16,384 columns but not above 1,048,576 rows. */
const EXCEL_MAX_COLUMNS = 16_384;
const EXCEL_MAX_ROWS = 1_048_576;
/** Rows below the last used row a clipped validation / defined name still covers (as `applyStatusValidation`). */
const RANGE_HEADROOM = 1000;
const MAX_DEFINED_NAME_CHARS = 64 * 1024;
const MAX_DEFINED_NAMES = 10_000;
const MAX_SHEETS = 1_000;
const MAX_RELATIONSHIPS = 100_000;
const MiB = 1024 * 1024;

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const REL_HYPERLINK = `${REL}/hyperlink`;
const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

function findEocd(data: Buffer): number {
  const stop = Math.max(0, data.length - EOCD_MIN - MAX_COMMENT);
  for (let i = data.length - EOCD_MIN; i >= stop; i--) {
    if (data.readUInt32LE(i) === EOCD_SIG) return i;
  }
  return -1;
}

// ---------------------------------------------------------------------------------------------
// Entry names
// ---------------------------------------------------------------------------------------------

type Role =
  | { kind: 'contentTypes' | 'rootRels' | 'workbook' | 'workbookRels' | 'sst' | 'styles' }
  | { kind: 'sheet'; num: string }
  | { kind: 'sheetRels'; num: string }
  | { kind: 'theme'; name: string }
  | { kind: 'docProps'; name: string }
  | { kind: 'drop'; content: DroppedContent | null };

/** The unanchored patterns ExcelJS matches (after stripping one leading `/`), with the only exact name Rozgar accepts. */
const EXCELJS_PARTS: readonly { loose: RegExp; exact: RegExp }[] = [
  { loose: /xl\/worksheets\/sheet(\d+)[.]xml/, exact: /^xl\/worksheets\/sheet\d{1,5}\.xml$/ },
  { loose: /xl\/worksheets\/_rels\/sheet(\d+)[.]xml.rels/, exact: /^xl\/worksheets\/_rels\/sheet\d{1,5}\.xml\.rels$/ },
  { loose: /xl\/(comments\d+)[.]xml/, exact: /^xl\/comments\d{1,5}\.xml$/ },
  { loose: /xl\/tables\/(table\d+)[.]xml/, exact: /^xl\/tables\/table\d{1,5}\.xml$/ },
];

/** Per-part inflated-size caps (bytes) for the small parts; sheets / strings / styles share `maxTotalBytes`. */
const PART_CAP: Partial<Record<Role['kind'], number>> = {
  contentTypes: 4 * MiB,
  rootRels: 1 * MiB,
  workbook: 16 * MiB,
  workbookRels: 16 * MiB,
  sheetRels: 16 * MiB,
  theme: 4 * MiB,
  docProps: 1 * MiB,
};

/** Refuses names that two zip readers could resolve differently; JSZip resolves `.`, `..` and `//`. */
function checkName(name: string): void {
  if (name === '' || name.startsWith('/') || name.includes('\\')) throw new TooLarge();
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) throw new TooLarge();
  }
  const segments = name.split('/');
  // A directory entry ends with `/` (one empty last segment).
  if (segments[segments.length - 1] === '') segments.pop();
  for (const s of segments) if (s === '' || s === '.' || s === '..') throw new TooLarge();
}

function droppedContent(name: string): DroppedContent | null {
  if (name.endsWith('/')) return null; // directory entry
  if (/^xl\/(comments\d*\.xml|threadedComments\/|persons\/|drawings\/(_rels\/)?vmlDrawing)/i.test(name)) return 'comments';
  if (/^xl\/(media|drawings)\//i.test(name)) return 'images';
  if (/^xl\/tables\//i.test(name)) return 'tables';
  if (/^xl\/(charts|chartsheets)\//i.test(name)) return 'charts';
  if (/^xl\/(pivotTables|pivotCache)\//i.test(name)) return 'pivot_tables';
  if (/vbaProject\.bin$|^xl\/vbaProject/i.test(name)) return 'macros';
  if (/^xl\/externalLinks\//i.test(name)) return 'external_links';
  // Parts ExcelJS never kept either and nobody misses: Excel rebuilds or ignores them.
  if (/^(docProps\/|customXml\/|\[trash\]\/)|^xl\/(calcChain\.xml|metadata\.xml|printerSettings\/|_rels\/)/i.test(name)) return null;
  return 'other';
}

function classify(name: string): Role {
  switch (name) {
    case '[Content_Types].xml':
      return { kind: 'contentTypes' };
    case '_rels/.rels':
      return { kind: 'rootRels' };
    case 'xl/workbook.xml':
      return { kind: 'workbook' };
    case 'xl/_rels/workbook.xml.rels':
      return { kind: 'workbookRels' };
    case 'xl/sharedStrings.xml':
      return { kind: 'sst' };
    case 'xl/styles.xml':
      return { kind: 'styles' };
    case 'docProps/core.xml':
    case 'docProps/app.xml':
      return { kind: 'docProps', name };
  }
  let m = /^xl\/worksheets\/sheet(\d{1,5})\.xml$/.exec(name);
  if (m) return { kind: 'sheet', num: m[1]! };
  m = /^xl\/worksheets\/_rels\/sheet(\d{1,5})\.xml\.rels$/.exec(name);
  if (m) return { kind: 'sheetRels', num: m[1]! };
  if (/^xl\/theme\/theme\d{1,3}\.xml$/.test(name)) return { kind: 'theme', name };
  // A name ExcelJS would parse as a worksheet / comments / table part, but in disguise: refused.
  for (const p of EXCELJS_PARTS) if (p.loose.test(name) && !p.exact.test(name)) throw new TooLarge();
  return { kind: 'drop', content: droppedContent(name) };
}

// ---------------------------------------------------------------------------------------------
// Cell references
// ---------------------------------------------------------------------------------------------

interface Cell {
  row: number;
  col: number;
}

/** Strict `A1` (uppercase letters, no `$`, no entities). Anything else → TooLarge (refused). */
function strictCell(ref: string): Cell {
  let i = 0;
  let col = 0;
  while (i < ref.length && i < 4) {
    const c = ref.charCodeAt(i);
    if (c < 65 || c > 90) break;
    col = col * 26 + (c - 64);
    i++;
  }
  const digits = ref.slice(i);
  if (i === 0 || i > 3 || !/^[1-9][0-9]{0,6}$/.test(digits)) throw new TooLarge();
  return { row: Number(digits), col };
}

interface Area {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

/** Strict `A1` or `A1:B2`, normalized so top-left ≤ bottom-right. */
function strictRange(ref: string): Area {
  const parts = ref.split(':');
  if (parts.length > 2) throw new TooLarge();
  const a = strictCell(parts[0]!);
  const b = parts.length === 2 ? strictCell(parts[1]!) : a;
  return { top: Math.min(a.row, b.row), left: Math.min(a.col, b.col), bottom: Math.max(a.row, b.row), right: Math.max(a.col, b.col) };
}

const area = (r: Area) => (r.bottom - r.top + 1) * (r.right - r.left + 1);

function strictInt(value: string, max: number): number {
  if (!/^[0-9]{1,6}$/.test(value)) throw new TooLarge();
  const n = Number(value);
  if (n > max) throw new TooLarge();
  return n;
}

function columnNumber(letters: string): number {
  let col = 0;
  for (let i = 0; i < letters.length; i++) col = col * 26 + (letters.charCodeAt(i) - 64);
  return col;
}

function columnLetters(col: number): string {
  let s = '';
  for (let n = col; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

const SQREF_END = /^\$?([A-Z]{1,3})?\$?([0-9]{1,8})?$/;

/**
 * One `sqref` token (`G2:G1048576`, `G:G`, `2:5`, `B3`) as an area, or null when it isn't one of
 * those shapes (the token is dropped). A row past Excel's last row or a column past XFD is refused.
 */
function sqrefArea(token: string): Area | null {
  const ends = token.split(':');
  if (ends.length > 2) return null;
  const parsed = ends.map((e) => SQREF_END.exec(e));
  if (parsed.some((p) => !p || (p[1] === undefined && p[2] === undefined))) return null;
  const [a, b = a] = parsed as RegExpExecArray[];
  const hasCol = a![1] !== undefined;
  const hasRow = a![2] !== undefined;
  if (hasCol !== (b![1] !== undefined) || hasRow !== (b![2] !== undefined)) return null;
  if (!hasRow && ends.length === 1) return null; // a bare column letter
  const c1 = hasCol ? columnNumber(a![1]!) : 1;
  const c2 = hasCol ? columnNumber(b![1]!) : EXCEL_MAX_COLUMNS;
  const r1 = hasRow ? Number(a![2]) : 1;
  const r2 = hasRow ? Number(b![2]) : EXCEL_MAX_ROWS;
  if (c1 > EXCEL_MAX_COLUMNS || c2 > EXCEL_MAX_COLUMNS || r1 > EXCEL_MAX_ROWS || r2 > EXCEL_MAX_ROWS) throw new TooLarge();
  if (r1 < 1 || r2 < 1) return null;
  return { top: Math.min(r1, r2), left: Math.min(c1, c2), bottom: Math.max(r1, r2), right: Math.max(c1, c2) };
}

const areaRef = (a: Area) => {
  const tl = `${columnLetters(a.left)}${a.top}`;
  const br = `${columnLetters(a.right)}${a.bottom}`;
  return tl === br ? tl : `${tl}:${br}`;
};

// ---------------------------------------------------------------------------------------------
// Defined names, as ExcelJS materializes them (defined-name-xform.js, defined-names.js, col-cache.js)
// ---------------------------------------------------------------------------------------------

/** ExcelJS `colCache.decodeAddress`: lenient; rows are unbounded, columns over 16,384 throw. */
function excelDecodeAddress(value: string): { row: number; col: number } | null {
  let hasCol = false;
  let hasRow = false;
  let col = 0;
  let row = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (!hasRow && c >= 65 && c <= 90) {
      hasCol = true;
      col = col * 26 + c - 64;
    } else if (c >= 48 && c <= 57) {
      hasRow = true;
      row = row * 10 + c - 48;
    } else if (hasRow && hasCol && c !== 36) break;
  }
  if (hasCol && col > EXCEL_MAX_COLUMNS) return null; // throws in ExcelJS: the range is skipped
  return { row: hasRow ? row : NaN, col: hasCol ? col : NaN };
}

const DECODE_EX_RE = /(?:(?:(?:'((?:[^']|'')*)')|([^'^ !]*))!)?(.*)/;
const RANGE_RE = /[$](\w+)[$](\d+)(:[$](\w+)[$](\d+))?/;

/** Cells ExcelJS's `CellMatrix.addCell(range)` creates for one range string (Infinity if unbounded). */
function excelRangeCells(range: string): number | null {
  const ref = DECODE_EX_RE.exec(range)?.[3] ?? '';
  const parts = ref.split(':');
  if (parts.length > 1) {
    const a = excelDecodeAddress(parts[0]!);
    const b = excelDecodeAddress(parts[1]!);
    if (!a || !b) return null;
    const rows = Math.abs(a.row - b.row) + 1;
    const cols = Math.abs(a.col - b.col) + 1;
    const cells = rows * cols;
    return Number.isNaN(cells) ? 0 : cells;
  }
  return excelDecodeAddress(ref) ? 1 : null;
}

/** ExcelJS `extractRanges` + the `rangeRegexp` filter: the cells one `<definedName>` materializes. */
function definedNameCells(text: string): number {
  let total = 0;
  const add = (range: string) => {
    const cells = excelRangeCells(range);
    if (cells === null) return; // ExcelJS: not a valid range, dropped
    if (RANGE_RE.test(range.split('!').pop() ?? '')) total += cells;
  };
  let quotesOpened = false;
  let last = '';
  for (const item of text.split(',')) {
    if (!item) continue;
    let quotes = 0;
    for (let i = 0; i < item.length; i++) if (item.charCodeAt(i) === 0x27) quotes++;
    if (quotes === 0) {
      if (quotesOpened) last += `${item},`;
      else add(item);
      continue;
    }
    const even = quotes % 2 === 0;
    if (!quotesOpened && even) add(item);
    else if (quotesOpened && !even) {
      quotesOpened = false;
      add(last + item);
      last = '';
    } else {
      quotesOpened = true;
      last += `${item},`;
    }
  }
  return total;
}

/** A defined name that is one absolute range (`Sheet!$A$1:$G$1048576`): the only shape the guard rewrites. */
const SIMPLE_NAME_RANGE = /^((?:'(?:[^']|'')+'|[^'!,\s]+)!)?\$([A-Z]{1,3})\$([0-9]{1,8}):\$([A-Z]{1,3})\$([0-9]{1,8})$/;

// ---------------------------------------------------------------------------------------------
// Budgets
// ---------------------------------------------------------------------------------------------

interface Resolved {
  maxRows: number;
  maxCells: number;
  maxColumns: number;
  maxMerges: number;
  maxSharedStrings: number;
  maxValidationCells: number;
  maxStyleRecords: number;
  maxRunsPerString: number;
  maxStringChars: number;
  maxRunReferences: number;
  maxTextReferenceChars: number;
  maxSheetElements: number;
}

function resolve(limits: ZipLimits): Resolved {
  const d = DEFAULT_ZIP_LIMITS;
  return {
    maxRows: limits.maxRows,
    maxCells: limits.maxCells,
    maxColumns: limits.maxColumns ?? d.maxColumns!,
    maxMerges: limits.maxMerges ?? d.maxMerges!,
    maxSharedStrings: limits.maxSharedStrings ?? limits.maxCells,
    maxValidationCells: limits.maxValidationCells ?? limits.maxCells * 2,
    maxStyleRecords: limits.maxStyleRecords ?? d.maxStyleRecords!,
    maxRunsPerString: limits.maxRunsPerString ?? d.maxRunsPerString!,
    maxStringChars: limits.maxStringChars ?? d.maxStringChars!,
    maxRunReferences: limits.maxRunReferences ?? d.maxRunReferences!,
    maxTextReferenceChars: limits.maxTextReferenceChars ?? limits.maxTotalBytes,
    maxSheetElements: limits.maxSheetElements ?? d.maxSheetElements!,
  };
}

/** Totals across every scanned part of one archive. */
class Budget {
  rows = 0;
  /** Cells plus merged cells. */
  cells = 0;
  merges = 0;
  validationCells = 0;
  definedNameCells = 0;
  sharedStrings = 0;
  runReferences = 0;
  textReferenceChars = 0;
  columns = 0;
  sheetElements = 0;
  readonly cellKinds: Record<CellKind, number> = { empty: 0, null: 0, number: 0, string: 0, richText: 0, boolean: 0, error: 0, formula: 0 };
  constructor(readonly l: Resolved) {}

  check(): void {
    const l = this.l;
    if (this.rows > l.maxRows || this.cells > l.maxCells || this.merges > l.maxMerges) throw new TooLarge();
    if (this.validationCells > l.maxValidationCells || this.definedNameCells > l.maxCells || this.sharedStrings > l.maxSharedStrings) {
      throw new TooLarge();
    }
    if (this.runReferences > l.maxRunReferences || this.textReferenceChars > l.maxTextReferenceChars) throw new TooLarge();
    if (this.sheetElements > l.maxSheetElements) throw new TooLarge();
  }

  usage(): RepackUsage {
    const { cells, runReferences, textReferenceChars, columns, sheetElements } = this;
    return { cells, cellKinds: { ...this.cellKinds }, runReferences, textReferenceChars, columns, sheetElements };
  }
}

/** Characters (UTF-16 units) of latin1-viewed UTF-8 text, an entity counting as one. Carries state across chunks. */
class CharCounter {
  chars = 0;
  #entity = -1;
  add(s: string): void {
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (this.#entity >= 0) {
        if (c === 0x3b || ++this.#entity > 12) this.#entity = -1;
        continue;
      }
      if (c === 0x26) {
        this.chars += 1;
        this.#entity = 0;
      } else if (c < 0x80 || c >= 0xc0) this.chars += c >= 0xf0 ? 2 : 1;
      // 0x80–0xBF: a UTF-8 continuation byte, part of the previous character.
    }
  }
  reset(): void {
    this.chars = 0;
    this.#entity = -1;
  }
}

// ---------------------------------------------------------------------------------------------
// Part handlers
// ---------------------------------------------------------------------------------------------

interface StringTable {
  /** Runs charged per `<si>` (every `r` / `rPh` element: an upper bound on what ExcelJS builds). */
  runs: number[];
  chars: number[];
  /** Entries ExcelJS reads as rich text (an exact `<r>` directly in the `<si>`); a set, they are few. */
  rich: Set<number>;
}

function sharedStringsHandler(b: Budget, table: StringTable): TagHandler {
  const l = b.l;
  let runs = 0;
  let rich = false;
  let depth = 0;
  const counter = new CharCounter();
  const finish = () => {
    if (counter.chars > l.maxStringChars) throw new TooLarge();
    if (rich) table.rich.add(table.runs.length);
    table.runs.push(runs);
    table.chars.push(counter.chars);
  };
  const h: TagHandler = {
    capturing: false,
    onText(t) {
      counter.add(t);
      if (counter.chars > l.maxStringChars) throw new TooLarge();
    },
    onTag(tag) {
      if (tag.local === 'si') {
        b.sharedStrings += 1;
        if (b.sharedStrings > l.maxSharedStrings) throw new TooLarge();
        // Only an exact `<si>` is an entry to ExcelJS (it refuses a prefixed one); B1-RC01: the table
        // must line up with ExcelJS's or a cell is charged for a different string.
        if (tag.name !== 'si') return;
        runs = 0;
        rich = false;
        depth = 0;
        counter.reset();
        if (tag.selfClosing) finish();
        else h.capturing = true;
        return;
      }
      if (!h.capturing) return;
      if (tag.local === 'r' || tag.local === 'rPh') {
        runs += 1;
        if (runs > l.maxRunsPerString) throw new TooLarge();
      }
      if (depth === 0 && tag.name === 'r') rich = true;
      if (!tag.selfClosing) depth += 1;
    },
    onEndTag(name) {
      if (!h.capturing) return;
      if (name !== 'si') {
        depth -= 1;
        return;
      }
      h.capturing = false;
      finish();
    },
  };
  return h;
}

const STYLE_RECORDS = new Set(['xf', 'numFmt', 'font', 'fill', 'border', 'dxf', 'cellStyle', 'tableStyle', 'tableStyleElement', 'color', 'rgbColor']);

function stylesHandler(b: Budget): TagHandler {
  const l = b.l;
  const counts = new Map<string, number>();
  let total = 0;
  return {
    capturing: false,
    onText() {},
    onEndTag() {},
    onTag(tag) {
      // Every element counts towards an overall cap; the record kinds ExcelJS materializes also have their own.
      if (++total > l.maxStyleRecords * 25) throw new TooLarge();
      if (!STYLE_RECORDS.has(tag.local)) return;
      const n = (counts.get(tag.local) ?? 0) + 1;
      counts.set(tag.local, n);
      // Colors appear in every font / fill / border: allow them the combined count.
      if (n > (tag.local === 'color' || tag.local === 'rgbColor' ? l.maxStyleRecords * 6 : l.maxStyleRecords)) throw new TooLarge();
    },
  };
}

/** Elements that point (by `r:id`) at parts the re-pack drops; ExcelJS would fail on the dangling id. */
const SHEET_REFS_TO_DROPPED = new Set(['drawing', 'legacyDrawing', 'legacyDrawingHF', 'drawingHF', 'picture', 'tableParts', 'oleObjects', 'controls', 'webPublishItems']);

interface SheetStats {
  maxRow: number;
}

/** `<rPr>` children ExcelJS's FontXform reads in a rich-text run (`rFont` is the font name there). */
const FONT_CHILDREN = new Set(['b', 'i', 'u', 'charset', 'color', 'condense', 'extend', 'family', 'outline', 'vertAlign', 'scheme', 'shadow', 'strike', 'sz', 'rFont']);
/** `<row>` attributes kept (what ExcelJS reads, plus Excel's height / format flags); `r` is always rewritten. */
const ROW_ATTRS = new Set(['spans', 's', 'hidden', 'bestFit', 'ht', 'outlineLevel', 'collapsed', 'customHeight', 'customFormat']);
const ATTR_NAME = /^[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?$/;
/** Text and font markup one cell may carry (32,767 characters, entity-escaped, in rich-text runs). */
const MAX_CELL_CHARS = 2 * MiB;

/** A start tag rebuilt from decoded, re-escaped attribute values: `first` (if any), then `keep` (null: all). */
function canonicalTag(name: string, a: Map<string, string>, keep: ReadonlySet<string> | null, selfClosing: boolean, first?: [string, string]): string {
  const out = new Map<string, string>();
  if (first) out.set(first[0], first[1]);
  for (const [k, v] of a) {
    if ((keep === null || keep.has(k)) && ATTR_NAME.test(k) && !out.has(k)) out.set(k, rawOf(textOf(v)));
  }
  return startTag(name, out, selfClosing);
}

/** Where a cell's descendant sits; decides what ExcelJS's CellXform does with its text. */
type Frame = 'f' | 'v' | 'is' | 't' | 'r' | 'rPr' | 'rt' | 'skip';

interface Run {
  /** Canonical `<rPr>` children, or null without `<rPr>`. */
  font: string | null;
  /** Raw text of the run's last `<t>`, or null without one. */
  text: string | null;
}

/**
 * One `<c>`, read the way ExcelJS's CellXform reads well-formed input (B1-RC01): the text of `<f>` is
 * the formula; the text of `<v>` and of `<t>` (in the cell or its `<is>`) is the value; each `<r>` is a
 * rich-text run (its `<rPr>` font and its last `<t>`). Everything else (unknown children, `<rPh>`,
 * CDATA, which ExcelJS's SAX adapter skips) is left out. The canonical cell that replaces the original
 * holds exactly what was read, so the budgets are charged on what ExcelJS will build from it.
 */
class CellReader {
  readonly frames: Frame[] = [];
  formula = '';
  plain = '';
  fAttrs: Map<string, string> | null = null;
  readonly runs: Run[] = [];
  /** Characters collected (text and fonts): one cell is never more than MAX_CELL_CHARS. */
  #size = 0;
  constructor(private readonly maxRuns: number) {}

  /** One reader per sheet, reset per cell: a sheet has up to `maxCells` of them. */
  reset(): this {
    this.frames.length = 0;
    this.runs.length = 0;
    this.formula = '';
    this.plain = '';
    this.fAttrs = null;
    this.#size = 0;
    return this;
  }

  #grow(n: number): void {
    this.#size += n;
    if (this.#size > MAX_CELL_CHARS) throw new TooLarge();
  }

  open(name: string, body: string, selfClosing: boolean): void {
    const parent: Frame | 'c' = this.frames.length === 0 ? 'c' : this.frames[this.frames.length - 1]!;
    const run = this.runs[this.runs.length - 1];
    let frame: Frame = 'skip';
    if (parent === 'c' || parent === 'is') {
      if (name === 't' || name === 'r' || (parent === 'c' && (name === 'f' || name === 'v' || name === 'is'))) frame = name;
    } else if (parent === 'r') {
      if (name === 'rPr') frame = 'rPr';
      else if (name === 't') frame = 'rt';
    } else if (parent === 'rPr' && FONT_CHILDREN.has(name)) {
      // Last one wins in ExcelJS, on the original and on the copy alike; children are ignored.
      const tag = canonicalTag(name, attributes(body), null, true);
      this.#grow(tag.length);
      run!.font = (run!.font ?? '') + tag;
    }
    switch (frame) {
      case 'f':
        this.fAttrs = attributes(body); // ExcelJS: each <f> overwrites t / si / ref
        break;
      case 'r':
        if (this.runs.length >= this.maxRuns) throw new TooLarge();
        this.runs.push({ font: null, text: null });
        break;
      case 'rPr':
        run!.font = '';
        break;
      case 'rt':
        run!.text = '';
        break;
    }
    if (!selfClosing) this.frames.push(frame);
  }

  text(t: string, cdata: boolean): void {
    if (cdata || this.frames.length === 0) return;
    const top = this.frames[this.frames.length - 1];
    if (top === 'f' || top === 'v' || top === 't' || top === 'rt') this.#grow(t.length);
    if (top === 'f') this.formula += t;
    else if (top === 'v' || top === 't') this.plain += t;
    else if (top === 'rt') this.runs[this.runs.length - 1]!.text += t;
  }

  /** Closes a descendant; false when the end tag is the cell's own. */
  close(): boolean {
    return this.frames.pop() !== undefined;
  }
}

const runXml = (r: Run) =>
  `<r>${r.font === null ? '' : `<rPr>${r.font}</rPr>`}${r.text === null ? '' : `<t xml:space="preserve">${rawOf(textOf(r.text))}</t>`}</r>`;

/**
 * The canonical `<c>` for what `cell` read (B1-RC01), charged against the budget: `r` is the position the
 * guard counted, `s` ExcelJS's `parseInt`, `t` one of `s` / `str` / `inlineStr` / `b` / `e` / `n` (the
 * decoded attribute, as ExcelJS compares it; anything else is a number to ExcelJS), a shared-string
 * index the integer ExcelJS's `parseInt` makes of the value.
 */
function canonicalCell(cell: CellReader, a: Map<string, string>, address: string, b: Budget, strings: StringTable): string {
  const tRaw = a.get('t');
  const t = tRaw === undefined ? undefined : textOf(tRaw);
  const type = t === 's' || t === 'str' || t === 'inlineStr' || t === 'b' || t === 'e' ? t : 'n';
  const sRaw = a.get('s');
  const s = sRaw === undefined ? '' : textOf(sRaw);
  const styleId = s === '' ? NaN : parseInt(s, 10);
  const attrs = new Map([['r', address]]);
  if (Number.isSafeInteger(styleId)) attrs.set('s', String(styleId === 0 ? 0 : styleId));
  if (t !== undefined) attrs.set('t', type);
  const styled = attrs.has('s') && styleId !== 0;

  const formula = textOf(cell.formula);
  const plain = textOf(cell.plain);
  const shareType = cell.fAttrs?.get('t');
  let inner = '';
  let kind: CellKind | null = null;
  if (formula !== '' || (shareType !== undefined && textOf(shareType) !== '')) {
    const fa = new Map<string, string>();
    for (const k of ['t', 'si', 'ref']) {
      const v = cell.fAttrs?.get(k);
      if (v !== undefined) fa.set(k, rawOf(textOf(v)));
    }
    inner = formula === '' ? startTag('f', fa, true) : `${startTag('f', fa, false)}${rawOf(formula)}</f>`;
    if (plain !== '') inner += `<v>${rawOf(plain)}</v>`;
    kind = 'formula';
  } else if (type === 's') {
    if (plain !== '') {
      const parsed = parseInt(plain, 10);
      // ExcelJS fails on an index with no string (`undefined.richText`): not a workbook anyone agrees on.
      if (!(parsed >= 0 && parsed < strings.runs.length)) throw new Corrupt();
      const idx = parsed === 0 ? 0 : parsed; // -0
      inner = `<v>${idx}</v>`;
      b.runReferences += Math.max(1, strings.runs[idx]!);
      b.textReferenceChars += strings.chars[idx]!;
      kind = strings.rich.has(idx) ? 'richText' : 'string';
    }
  } else if (type === 'inlineStr') {
    if (cell.runs.length > 0) {
      inner = `<is>${cell.runs.map(runXml).join('')}</is>`;
      b.runReferences += cell.runs.length;
      kind = 'richText';
    } else if (plain !== '') {
      inner = `<is><t xml:space="preserve">${rawOf(plain)}</t></is>`;
      b.runReferences += 1;
      kind = 'string';
    }
  } else if (plain !== '') {
    inner = `<v>${rawOf(plain)}</v>`;
    kind = type === 'str' ? 'string' : type === 'b' ? 'boolean' : type === 'e' ? 'error' : 'number';
    if (type === 'str') b.runReferences += 1;
  }
  kind ??= styled ? 'null' : 'empty';
  b.cellKinds[kind] += 1;
  return inner === '' ? startTag('c', attrs, true) : `${startTag('c', attrs, false)}${inner}</c>`;
}

function sheetHandler(b: Budget, strings: StringTable, hyperlinkIds: Set<string>, notes: RepackNotes, stats: SheetStats): TagHandler {
  const l = b.l;
  let row = 0;
  let col = 0;
  let cols = 0;
  /** Columns ExcelJS's `Column.fromModel` creates from this sheet's `<col>`s so far (B1-RC02). */
  let colSpan = 0;
  /** Inside the exact `<sheetData>`, the only cell data ExcelJS reads, which is rewritten canonically. */
  let inSheetData = false;
  /** Depth inside a dropped (non-canonical) element of `<sheetData>`. */
  let skip = 0;
  let inRow = false;
  const reader = new CellReader(l.maxRunsPerString);
  /** The open cell (`reader`), if any. */
  let cell: CellReader | null = null;
  let cellAttrs = new Map<string, string>();
  let cellAddress = '';
  let replacement = '';

  /** Position and caps of a `<c>` (the `r` attribute is read strictly). */
  const placeCell = (a: Map<string, string>) => {
    const r = a.get('r');
    if (r === undefined) col += 1;
    else {
      const c = strictCell(r);
      col = c.col;
      if (c.row > l.maxRows) throw new TooLarge();
      stats.maxRow = Math.max(stats.maxRow, c.row);
    }
    if (col > l.maxColumns) throw new TooLarge();
    b.cells += 1;
    b.check();
    return `${columnLetters(col)}${row}`;
  };

  /** Everything inside `<sheetData>`: rows and cells are rebuilt, anything else is dropped. */
  function sheetDataTag(tag: { name: string; body: string; selfClosing: boolean }): Action {
    const { name, body, selfClosing } = tag;
    if (skip > 0) {
      if (!selfClosing) skip += 1;
      return 'keep'; // inside a dropped element: never written
    }
    if (cell) {
      cell.open(name, body, selfClosing);
      return 'keep'; // rebuilt at the cell's end tag
    }
    if (!inRow) {
      if (name !== 'row') return drop(selfClosing);
      const a = attributes(body);
      const r = a.get('r');
      row = r === undefined ? row + 1 : strictInt(r, EXCEL_MAX_ROWS);
      col = 0;
      b.rows += 1;
      if (row > l.maxRows) throw new TooLarge();
      stats.maxRow = Math.max(stats.maxRow, row);
      b.check();
      if (!selfClosing) inRow = true;
      return { replace: canonicalTag('row', a, ROW_ATTRS, selfClosing, ['r', String(row)]) };
    }
    if (name !== 'c') return drop(selfClosing);
    const a = attributes(body);
    const address = placeCell(a);
    reader.reset();
    if (selfClosing) {
      const xml = canonicalCell(reader, a, address, b, strings);
      b.check();
      return { replace: xml };
    }
    cell = reader;
    cellAttrs = a;
    cellAddress = address;
    h.capturing = true;
    // Nothing of the original cell is written or buffered: canonicalCell builds it from the events.
    return 'rebuild';
  }

  function drop(selfClosing: boolean): Action {
    if (!selfClosing) skip = 1;
    return 'drop';
  }

  const h: TagHandler = {
    capturing: false,
    onText(t, cdata) {
      cell?.text(t, cdata === true);
    },
    onEndTag(name) {
      if (!inSheetData) return;
      if (skip > 0) skip -= 1;
      else if (cell) {
        if (cell.close()) return;
        replacement = canonicalCell(cell, cellAttrs, cellAddress, b, strings);
        cell = null;
        h.capturing = false;
        b.check();
      } else if (inRow) inRow = false;
      else if (name === 'sheetData') inSheetData = false;
    },
    onRebuildEnd() {
      return replacement;
    },
    onTag(tag) {
      if (inSheetData) return sheetDataTag(tag);
      const { name, local, body, selfClosing } = tag;
      if (name === 'sheetData') {
        if (!selfClosing) inSheetData = true;
        return 'keep';
      }
      // B1-RC02: every element outside the cell data is an object (or many) to ExcelJS.
      if (local !== 'col') b.sheetElements += 1;
      switch (local) {
        case 'mergeCell': {
          const ref = attributes(body).get('ref');
          if (ref === undefined) throw new Corrupt();
          const m = strictRange(ref);
          if (m.bottom > l.maxRows || m.right > l.maxColumns) throw new TooLarge();
          b.merges += 1;
          b.cells += area(m);
          break;
        }
        case 'col': {
          const a = attributes(body);
          // ExcelJS: parseInt(min || '0'); Column.fromModel then creates every column up to max(min - 1, max).
          const [min, max] = ['min', 'max'].map((key) => {
            const v = a.get(key);
            return v === undefined ? 0 : strictInt(v, EXCEL_MAX_COLUMNS);
          }) as [number, number];
          if (++cols > EXCEL_MAX_COLUMNS) throw new TooLarge();
          const reach = Math.max(min - 1, max);
          if (reach > colSpan) {
            b.columns += reach - colSpan;
            b.sheetElements += reach - colSpan;
            colSpan = reach;
          }
          break;
        }
        case 'dataValidation': {
          if (name !== 'dataValidation') {
            // x14:dataValidation (extLst): the range is an <xm:sqref> child; ExcelJS ignores the element.
            notes.extensionValidations += 1;
            break;
          }
          b.check();
          return clipValidation(tag);
        }
      }
      b.check();
      if (SHEET_REFS_TO_DROPPED.has(name)) return 'drop';
      if (name === 'hyperlink') {
        const id = attributes(body).get('r:id');
        if (id !== undefined && !hyperlinkIds.has(textOf(id))) return 'drop';
      }
      return 'keep';
    },
  };

  /** B1-RA2-03: rows clipped to the used rows + headroom; columns kept (and counted). */
  function clipValidation(tag: { name: string; body: string; selfClosing: boolean }) {
    const a = attributes(tag.body);
    const sqref = a.get('sqref');
    if (sqref === undefined) return 'drop' as const;
    const limit = stats.maxRow + RANGE_HEADROOM;
    const refs: string[] = [];
    let changed = false;
    for (const token of textOf(sqref).split(/\s+/)) {
      if (token === '') continue;
      const v = sqrefArea(token);
      if (!v || v.top > limit) {
        changed = true;
        continue;
      }
      if (v.bottom > limit) {
        v.bottom = limit;
        changed = true;
      }
      b.validationCells += area(v);
      b.check();
      refs.push(areaRef(v));
    }
    if (changed) notes.clippedRanges += 1;
    if (refs.length === 0) return 'drop' as const;
    a.set('sqref', refs.join(' '));
    return { replace: startTag(tag.name, a, tag.selfClosing) };
  }

  return h;
}

interface Relationship {
  /** Decoded Id (what `r:id` attributes are compared with). */
  id: string;
  raw: Map<string, string>;
  type: string;
  target: string;
}

function relsHandler(out: Relationship[]): TagHandler {
  const ids = new Set<string>();
  return {
    capturing: false,
    onText() {},
    onEndTag() {},
    onTag(tag) {
      if (tag.name !== 'Relationship') return;
      const a = attributes(tag.body);
      const id = textOf(a.get('Id') ?? '');
      if (id === '' || ids.has(id)) throw new Corrupt();
      ids.add(id);
      if (out.length >= MAX_RELATIONSHIPS) throw new TooLarge();
      // Only the attributes a relationship has: the rebuilt part carries nothing else.
      const raw = new Map([...a].filter(([k]) => k === 'Id' || k === 'Type' || k === 'Target' || k === 'TargetMode'));
      out.push({ id, raw, type: textOf(a.get('Type') ?? ''), target: textOf(a.get('Target') ?? '') });
    },
  };
}

/** First workbook pass: the `<sheet>` elements (name order) and their relationship ids. */
function workbookSheetsHandler(sheetIds: string[]): TagHandler {
  return {
    capturing: false,
    onText() {},
    onEndTag() {},
    onTag(tag) {
      if (tag.name !== 'sheet') return;
      if (sheetIds.length >= MAX_SHEETS) throw new TooLarge();
      sheetIds.push(textOf(attributes(tag.body).get('r:id') ?? ''));
    },
  };
}

/** Second workbook pass (output): defined names within budget, clipped, or dropped. */
function workbookNamesHandler(b: Budget, usedRows: number, notes: RepackNotes): TagHandler {
  let text = '';
  let open = '';
  let names = 0;
  const h: TagHandler = {
    capturing: false,
    onText(t) {
      text += t;
      if (text.length > MAX_DEFINED_NAME_CHARS) throw new TooLarge();
    },
    onTag(tag) {
      if (tag.name !== 'definedName') return 'keep';
      if (++names > MAX_DEFINED_NAMES) throw new TooLarge();
      if (tag.selfClosing) return 'keep';
      text = '';
      open = `<${tag.body}>`;
      h.capturing = true;
      return 'hold';
    },
    onEndTag(name) {
      if (name === 'definedName') h.capturing = false;
    },
    onHeldEnd() {
      const value = textOf(text);
      const cost = definedNameCells(value);
      if (b.definedNameCells + cost <= b.l.maxCells) {
        b.definedNameCells += cost;
        return true;
      }
      const m = SIMPLE_NAME_RANGE.exec(value);
      if (!m) {
        // Over budget and not a single range the guard can rewrite safely: left out (reported).
        notes.droppedDefinedNames += 1;
        return false;
      }
      const [, prefix = '', c1, r1, c2, r2] = m;
      const top = Math.min(Number(r1), Number(r2));
      const bottom = Math.max(Number(r1), Number(r2));
      if (bottom > EXCEL_MAX_ROWS) throw new TooLarge();
      const clipped = `${prefix}$${c1}$${top}:$${c2}$${Math.min(bottom, Math.max(top, usedRows + RANGE_HEADROOM))}`;
      const clippedCost = definedNameCells(clipped);
      // Still too wide (columns aren't clipped): a bomb, not a tracker.
      if (b.definedNameCells + clippedCost > b.l.maxCells) throw new TooLarge();
      b.definedNameCells += clippedCost;
      notes.clippedRanges += 1;
      return `${open}${rawOf(clipped)}</definedName>`;
    },
  };
  return h;
}

// ---------------------------------------------------------------------------------------------
// The archive
// ---------------------------------------------------------------------------------------------

/** Inflates `compressed` (raw DEFLATE), calling `onChunk` per output chunk; resolves with the size. */
function inflateCounting(compressed: Buffer, onChunk: (chunk: Buffer, total: number) => void): Promise<number> {
  return new Promise((resolve, reject) => {
    const z = createInflateRaw();
    let total = 0;
    let settled = false;
    const finish = (err: Error | null, n?: number) => {
      if (settled) return;
      settled = true;
      if (err) {
        z.destroy();
        reject(err);
      } else resolve(n ?? total);
    };
    z.on('data', (chunk: Buffer) => {
      total += chunk.length;
      try {
        onChunk(chunk, total);
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)));
      }
    });
    z.on('end', () => finish(null, total));
    z.on('error', (err) => finish(err));
    z.end(compressed);
  });
}

/** True when the extra-field block holds a field with `id` (0x7075: Info-ZIP Unicode Path). */
function hasExtraField(data: Buffer, start: number, len: number, id: number): boolean {
  let p = start;
  const end = start + len;
  while (p + 4 <= end) {
    if (data.readUInt16LE(p) === id) return true;
    p += 4 + data.readUInt16LE(p + 2);
  }
  return false;
}

interface Entry {
  name: string;
  nameStart: number;
  nameLen: number;
  flags: number;
  method: number;
  compressedSize: number;
  localOffset: number;
  /** Start of the entry's data (after the local header), set by `checkEntries`. */
  dataStart: number;
}

/**
 * Every central-directory record, walked by signature (as JSZip does). `consistent` is false when the
 * EOCD counts / size disagree with the records found (refused after the caps are applied).
 */
function centralDirectory(data: Buffer, maxEntries: number): { entries: Entry[]; consistent: boolean } {
  if (data.length < EOCD_MIN) throw new Corrupt();
  const eocd = findEocd(data);
  if (eocd === -1) throw new Corrupt();
  const diskEntries = data.readUInt16LE(eocd + 8);
  const entries = data.readUInt16LE(eocd + 10);
  const cdSize = data.readUInt32LE(eocd + 12);
  const cdOffset = data.readUInt32LE(eocd + 16);
  // ZIP64 markers: a tracker never needs ZIP64, and its sizes would need a second parser.
  if (entries === 0xffff || diskEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new TooLarge();
  if (entries > maxEntries) throw new TooLarge();
  // The directory must end right at the EOCD: no prepended junk and nothing between the records and the EOCD.
  if (cdOffset + cdSize !== eocd) throw new Corrupt();

  const out: Entry[] = [];
  let p = cdOffset;
  while (p + 4 <= eocd && data.readUInt32LE(p) === CEN_SIG) {
    if (p + 46 > eocd) throw new Corrupt();
    if (out.length >= maxEntries) throw new TooLarge();
    const nameLen = data.readUInt16LE(p + 28);
    const extraLen = data.readUInt16LE(p + 30);
    const commentLen = data.readUInt16LE(p + 32);
    const next = p + 46 + nameLen + extraLen + commentLen;
    if (next > eocd) throw new Corrupt();
    if (hasExtraField(data, p + 46 + nameLen, extraLen, 0x7075)) throw new TooLarge();
    const compressedSize = data.readUInt32LE(p + 20);
    const localOffset = data.readUInt32LE(p + 42);
    if (compressedSize === 0xffffffff || data.readUInt32LE(p + 24) === 0xffffffff || localOffset === 0xffffffff) throw new TooLarge();
    out.push({
      // latin1: one char per byte, so names compare byte for byte (whitelisted names are ASCII).
      name: data.toString('latin1', p + 46, p + 46 + nameLen),
      nameStart: p + 46,
      nameLen,
      flags: data.readUInt16LE(p + 8),
      method: data.readUInt16LE(p + 10),
      compressedSize,
      localOffset,
      dataStart: -1,
    });
    p = next;
  }
  return { entries: out, consistent: p === eocd && out.length === entries && out.length === diskEntries };
}

/** Checks every entry's local header and name; returns the roles. */
function checkEntries(data: Buffer, entries: Entry[]): Role[] {
  const seen = new Set<string>();
  return entries.map((e) => {
    if (e.flags & 0x1) throw new Corrupt(); // encrypted
    if (e.method !== 0 && e.method !== 8) throw new Corrupt();
    const lo = e.localOffset;
    if (lo + 30 > data.length || data.readUInt32LE(lo) !== LOC_SIG) throw new Corrupt();
    const localNameLen = data.readUInt16LE(lo + 26);
    const localExtraLen = data.readUInt16LE(lo + 28);
    const start = lo + 30 + localNameLen + localExtraLen;
    if (start + e.compressedSize > data.length) throw new Corrupt();
    // B1-RA2-01: the local-header name (what JSZip reads) must be the central one, byte for byte.
    if (localNameLen !== e.nameLen || !data.subarray(lo + 30, lo + 30 + localNameLen).equals(data.subarray(e.nameStart, e.nameStart + e.nameLen))) {
      throw new TooLarge();
    }
    if (hasExtraField(data, lo + 30 + localNameLen, localExtraLen, 0x7075)) throw new TooLarge();
    e.dataStart = start;
    checkName(e.name);
    const key = e.name.toLowerCase();
    if (seen.has(key)) throw new TooLarge();
    seen.add(key);
    return classify(e.name);
  });
}

/** Collects a part's text (latin1 view) as one buffer (the workbook, read twice). */
class TextCollector {
  #str = '';
  #bufs: Buffer[] = [];
  size = 0;
  constructor(private readonly cap: number) {}
  write = (s: string): void => {
    this.#str += s;
    this.size += s.length;
    if (this.size > this.cap) throw new TooLarge();
    if (this.#str.length > MiB) this.#flush();
  };
  #flush(): void {
    if (this.#str === '') return;
    this.#bufs.push(Buffer.from(this.#str, 'latin1'));
    this.#str = '';
  }
  result(): Buffer {
    this.#flush();
    return this.#bufs.length === 1 ? this.#bufs[0]! : Buffer.concat(this.#bufs);
  }
}

/** A part of the canonical zip, already deflated. */
interface OutPart {
  name: string;
  body: Buffer;
  crc: number;
  size: number;
}

/**
 * Streams a part's output (latin1 view) through DEFLATE as it is produced, so the main process holds
 * the compressed part, not the inflated one, while the guard works.
 */
class PartWriter {
  #str = '';
  #z = createDeflateRaw({ level: 1 });
  #out: Buffer[] = [];
  #crc = 0;
  #done: Promise<void>;
  size = 0;
  constructor(
    private readonly name: string,
    private readonly cap: number,
  ) {
    this.#z.on('data', (c: Buffer) => this.#out.push(c));
    this.#done = new Promise((resolve, reject) => {
      this.#z.on('end', resolve);
      this.#z.on('error', reject);
    });
  }
  write = (s: string): void => {
    this.#str += s;
    this.size += s.length;
    if (this.size > this.cap) throw new TooLarge();
    if (this.#str.length > 256 * 1024) this.#flush();
  };
  #flush(): void {
    if (this.#str === '') return;
    const b = Buffer.from(this.#str, 'latin1');
    this.#str = '';
    this.#crc = crc32(b, this.#crc);
    this.#z.write(b);
  }
  async finish(): Promise<OutPart> {
    this.#flush();
    this.#z.end();
    await this.#done;
    return { name: this.name, body: Buffer.concat(this.#out), crc: this.#crc, size: this.size };
  }
  abort(): void {
    this.#z.destroy();
  }
}

async function packBuffer(name: string, data: Buffer): Promise<OutPart> {
  return { name, body: await deflateRaw(data, { level: 1 }), crc: crc32(data), size: data.length };
}

/** A minimal zip writer: DEFLATE entries, no extra fields, ASCII names. */
function writeZip(parts: OutPart[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01
  for (const p of parts) {
    const { body, crc } = p;
    const name = Buffer.from(p.name, 'ascii');
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(LOC_SIG, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(DOS_DATE, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(p.size, 22);
    lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(CEN_SIG, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(DOS_DATE, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(p.size, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    locals.push(lh, name, body);
    centrals.push(ch, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(parts.length, 8);
  eocd.writeUInt16LE(parts.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const CONTENT_TYPE: Record<string, string> = {
  workbook: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
  sheet: 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml',
  sst: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml',
  styles: 'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml',
  theme: 'application/vnd.openxmlformats-officedocument.theme+xml',
  'docProps/core.xml': 'application/vnd.openxmlformats-package.core-properties+xml',
  'docProps/app.xml': 'application/vnd.openxmlformats-officedocument.extended-properties+xml',
};

function relationshipsXml(rels: Map<string, string>[]): Buffer {
  const body = rels.map((r) => startTag('Relationship', r, true)).join('');
  return Buffer.from(`${XML_DECL}<Relationships xmlns="${PKG_REL}">${body}</Relationships>`, 'latin1');
}

const rel = (id: string, type: string, target: string) =>
  new Map([
    ['Id', rawOf(id)],
    ['Type', rawOf(type)],
    ['Target', rawOf(target)],
  ]);

/** Checks a Tracker.xlsx buffer before it is parsed. Never throws. */
export async function checkZipBomb(data: Buffer, limits: ZipLimits = DEFAULT_ZIP_LIMITS): Promise<ZipCheck> {
  const r = await repackTracker(data, limits);
  return r.ok ? { ok: true } : r;
}

/**
 * Checks Tracker.xlsx and builds the canonical workbook ExcelJS may load (see the module comment).
 * Never throws.
 */
export async function repackTracker(data: Buffer, limits: ZipLimits = DEFAULT_ZIP_LIMITS): Promise<RepackResult> {
  try {
    return await repack(data, limits);
  } catch (err) {
    if (err instanceof TooLarge) return { ok: false, reason: 'too_large' };
    return { ok: false, reason: 'corrupt' };
  }
}

async function repack(data: Buffer, limits: ZipLimits): Promise<RepackResult> {
  const budget = new Budget(resolve(limits));
  const notes: RepackNotes = { dropped: [], droppedDefinedNames: 0, extensionValidations: 0, clippedRanges: 0 };
  const { entries, consistent } = centralDirectory(data, limits.maxEntries);
  // Every name and local header first: nothing is inflated from an archive with a disguised entry.
  const roles = checkEntries(data, entries);

  let total = 0;
  /** Inflates entry `n` once, feeding its text to `rewriter` (if any). */
  async function inflate(n: number, rewriter: XmlRewriter | null): Promise<void> {
    const e = entries[n]!;
    const cap = Math.min(PART_CAP[roles[n]!.kind] ?? Infinity, limits.maxTotalBytes - total);
    const body = data.subarray(e.dataStart, e.dataStart + e.compressedSize);
    let size: number;
    if (e.method === 0) {
      size = body.length;
      if (size > cap) throw new TooLarge();
      // Tags are ASCII, so latin1 keeps one char per byte and never splits a code point.
      rewriter?.feed(body.toString('latin1'));
    } else {
      size = await inflateCounting(body, (chunk, soFar) => {
        if (soFar > cap) throw new TooLarge();
        if (soFar > limits.ratioMinBytes && soFar > limits.maxRatio * Math.max(1, body.length)) throw new TooLarge();
        rewriter?.feed(chunk.toString('latin1'));
      });
    }
    rewriter?.end();
    total += size;
    if (total > limits.maxTotalBytes) throw new TooLarge();
    budget.check();
  }
  /** Inflates entry `n` through `handler`; with `outName`, returns the (rewritten) part under that name. */
  async function part(n: number, handler: TagHandler, outName: string | null): Promise<OutPart | null> {
    const w = outName === null ? null : new PartWriter(outName, limits.maxTotalBytes);
    try {
      await inflate(n, new XmlRewriter(handler, w?.write ?? null));
    } catch (err) {
      w?.abort();
      throw err;
    }
    return (await w?.finish()) ?? null;
  }
  const indexOf = (kind: Role['kind']) => roles.findIndex((r) => r.kind === kind);
  const all = <K extends Role['kind']>(kind: K) =>
    roles.flatMap((r, n) => (r.kind === kind ? [{ n, role: r as Extract<Role, { kind: K }> }] : []));
  const done = new Set<number>();

  // 1. Workbook relationships and the sheets they name, in workbook order.
  const workbookRels: Relationship[] = [];
  const wbRelsAt = indexOf('workbookRels');
  if (wbRelsAt >= 0) {
    await part(wbRelsAt, relsHandler(workbookRels), null);
    done.add(wbRelsAt);
  }
  const workbookAt = indexOf('workbook');
  let workbookXml: Buffer | null = null;
  const sheetIds: string[] = [];
  if (workbookAt >= 0) {
    // Kept as is for the second (output) pass once the sheets' used rows are known.
    const text = new TextCollector(PART_CAP.workbook!);
    await inflate(workbookAt, new XmlRewriter(workbookSheetsHandler(sheetIds), text.write));
    workbookXml = text.result();
    done.add(workbookAt);
  }
  const sheetParts = new Map(all('sheet').map(({ n, role }) => [`xl/worksheets/sheet${role.num}.xml`, { n, num: role.num }]));
  const relById = new Map(workbookRels.map((r) => [r.id, r]));
  /** Original sheet number → canonical number, and the relationship id each canonical sheet keeps. */
  const canonical = new Map<string, { k: number; rawId: string }>();
  const usedIds = new Set<string>();
  for (const id of sheetIds) {
    const r = relById.get(id);
    if (!r) continue; // ExcelJS skips a <sheet> without a relationship (e.g. a chartsheet's is dropped below)
    if (usedIds.has(id)) throw new Corrupt();
    usedIds.add(id);
    // ExcelJS's own lookup (workbook-xform.js reconcile).
    const target = sheetParts.get(`xl/${r.target.replace(/^(\s|\/xl\/)+/, '')}`);
    if (!target) continue;
    if (canonical.has(target.num)) throw new Corrupt();
    canonical.set(target.num, { k: canonical.size + 1, rawId: r.raw.get('Id')! });
  }

  // 2. Shared strings (sheets charge their references), styles.
  const out: OutPart[] = [];
  const strings: StringTable = { runs: [], chars: [], rich: new Set() };
  const sstAt = indexOf('sst');
  if (sstAt >= 0) {
    out.push((await part(sstAt, sharedStringsHandler(budget, strings), 'xl/sharedStrings.xml'))!);
    done.add(sstAt);
  }
  const stylesAt = indexOf('styles');
  if (stylesAt >= 0) {
    out.push((await part(stylesAt, stylesHandler(budget), 'xl/styles.xml'))!);
    done.add(stylesAt);
  }

  // 3. Sheet relationships: only external hyperlinks are kept.
  const hyperlinks = new Map<string, Relationship[]>();
  for (const { n, role } of all('sheetRels')) {
    const rels: Relationship[] = [];
    await part(n, relsHandler(rels), null);
    done.add(n);
    hyperlinks.set(
      role.num,
      rels.filter((r) => r.type === REL_HYPERLINK),
    );
  }

  // 4. Every sheet is scanned (caps apply to all); only the ones the workbook uses are copied.
  let usedRows = 0;
  const sheetsOut: OutPart[] = [];
  const sheetRelsOut: OutPart[] = [];
  for (const { n, role } of all('sheet')) {
    const c = canonical.get(role.num);
    const links = hyperlinks.get(role.num) ?? [];
    const stats: SheetStats = { maxRow: 0 };
    const xml = await part(n, sheetHandler(budget, strings, new Set(links.map((r) => r.id)), notes, stats), c ? `xl/worksheets/sheet${c.k}.xml` : null);
    done.add(n);
    if (!c || !xml) continue;
    usedRows = Math.max(usedRows, stats.maxRow);
    sheetsOut[c.k - 1] = xml;
    if (links.length > 0) sheetRelsOut.push(await packBuffer(`xl/worksheets/_rels/sheet${c.k}.xml.rels`, relationshipsXml(links.map((r) => r.raw))));
  }

  // 5. The workbook again, now with defined names checked against the used rows.
  if (workbookXml) {
    const w = new PartWriter('xl/workbook.xml', PART_CAP.workbook!);
    try {
      const rw = new XmlRewriter(workbookNamesHandler(budget, usedRows, notes), w.write);
      rw.feed(workbookXml.toString('latin1'));
      rw.end();
      budget.check();
    } catch (err) {
      w.abort();
      throw err;
    }
    out.unshift(await w.finish());
  }

  // 6. Themes and document properties: checked and copied unchanged.
  const themes: string[] = [];
  const docProps: string[] = [];
  for (const kind of ['theme', 'docProps'] as const) {
    for (const { n, role } of all(kind)) {
      out.push((await part(n, NO_HANDLER, role.name))!);
      done.add(n);
      (kind === 'theme' ? themes : docProps).push(role.name);
    }
  }

  // 7. Everything else is inflated only to enforce the caps, and left out.
  const dropped = new Set<DroppedContent>();
  for (let n = 0; n < entries.length; n++) {
    if (done.has(n)) continue;
    await inflate(n, null);
    const r = roles[n]!;
    if (r.kind === 'drop' && r.content) dropped.add(r.content);
  }
  const ORDER: DroppedContent[] = ['comments', 'images', 'tables', 'charts', 'pivot_tables', 'macros', 'external_links', 'other'];
  notes.dropped = ORDER.filter((d) => dropped.has(d));
  // An EOCD that hides records is not a zip anything else would agree on.
  if (!consistent) throw new Corrupt();

  // 8. The package parts, rebuilt from what was copied.
  const sheets = sheetsOut.filter((p): p is OutPart => p !== undefined);
  const wbRels: Map<string, string>[] = [];
  for (const { k, rawId } of [...canonical.values()].sort((a, b) => a.k - b.k)) {
    wbRels.push(new Map([['Id', rawId], ['Type', `${REL}/worksheet`], ['Target', `worksheets/sheet${k}.xml`]]));
  }
  const freeId = (base: string) => {
    let id = base;
    for (let i = 2; relById.has(id) || usedIds.has(id); i++) id = `${base}${i}`;
    usedIds.add(id);
    return id;
  };
  if (stylesAt >= 0) wbRels.push(rel(freeId('rzStyles'), `${REL}/styles`, 'styles.xml'));
  if (sstAt >= 0) wbRels.push(rel(freeId('rzStrings'), `${REL}/sharedStrings`, 'sharedStrings.xml'));
  for (const t of themes) wbRels.push(rel(freeId('rzTheme'), `${REL}/theme`, t.slice('xl/'.length)));

  const overrides: [string, string][] = [];
  if (workbookXml) overrides.push(['/xl/workbook.xml', CONTENT_TYPE['workbook']!]);
  for (const p of sheets) overrides.push([`/${p.name}`, CONTENT_TYPE['sheet']!]);
  if (sstAt >= 0) overrides.push(['/xl/sharedStrings.xml', CONTENT_TYPE['sst']!]);
  if (stylesAt >= 0) overrides.push(['/xl/styles.xml', CONTENT_TYPE['styles']!]);
  for (const t of themes) overrides.push([`/${t}`, CONTENT_TYPE['theme']!]);
  for (const d of docProps) overrides.push([`/${d}`, CONTENT_TYPE[d]!]);
  const types =
    `${XML_DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    overrides.map(([p, t]) => `<Override PartName="${p}" ContentType="${t}"/>`).join('') +
    '</Types>';
  const rootRels = [rel('rId1', `${REL}/officeDocument`, 'xl/workbook.xml')];
  if (docProps.includes('docProps/core.xml')) rootRels.push(rel('rId2', `${PKG_REL}/metadata/core-properties`, 'docProps/core.xml'));
  if (docProps.includes('docProps/app.xml')) rootRels.push(rel('rId3', `${REL}/extended-properties`, 'docProps/app.xml'));

  const parts: OutPart[] = [
    await packBuffer('[Content_Types].xml', Buffer.from(types, 'latin1')),
    await packBuffer('_rels/.rels', relationshipsXml(rootRels)),
    ...out.filter((p) => p.name === 'xl/workbook.xml'),
    await packBuffer('xl/_rels/workbook.xml.rels', relationshipsXml(wbRels)),
    ...sheets,
    ...sheetRelsOut,
    ...out.filter((p) => p.name !== 'xl/workbook.xml'),
  ];
  return { ok: true, data: writeZip(parts), notes, usage: budget.usage() };
}
