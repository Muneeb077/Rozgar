/**
 * Spreadsheet rows -> company rows (M5-1, pure; main thread, after the worker extracted the cells).
 *
 * - Headers: case- and space-insensitive aliases in the first 5 rows of a sheet. A sheet without a
 *   name column, or without both a careers-link and a website column, is skipped with a reason.
 * - Sheets: "Summary" sheets are skipped. When an `All` sheet exists, every other sheet whose rows are
 *   all in `All` (compared by row content, not by name) is skipped as its duplicate. Sheets named like
 *   "not verified" are always read, and their rows are planned **off**.
 * - Values: names trimmed (inner whitespace collapsed); provinces normalized to the 2-letter code
 *   (full English / French names too), unknown -> null.
 */
import { companyNameKey, PROVINCES, type Province } from '../../../shared/contracts';
import type { RawSheet, SheetCell } from './extract-types';

/** Data rows an import reads at most (all sheets read together). */
export const IMPORT_MAX_DATA_ROWS = 60_000;
/** Rows searched for the header row. */
export const HEADER_SEARCH_ROWS = 5;

export type ImportField = 'name' | 'careers' | 'website' | 'province' | 'city' | 'linkType' | 'techJobs';

/** Header aliases, compared after {@link headerKey} (lower case, letters and digits only). */
export const HEADER_ALIASES: Readonly<Record<ImportField, readonly string[]>> = {
  name: ['Company Name', 'Company', 'Name', 'Employer', 'Employer Name', 'Organization', 'Organisation'],
  careers: ['Careers / Job Board Link', 'Careers URL', 'Careers', 'Job Board', 'Jobs URL', 'Careers Link', 'Careers Page', 'Job Board Link', 'Jobs Page'],
  website: ['Website', 'URL', 'Site', 'Web Site', 'Homepage'],
  province: ['Province', 'Prov', 'Region', 'Province/Territory', 'State'],
  city: ['City', 'Town'],
  linkType: ['Link Type', 'ATS'],
  techJobs: ['Tech Jobs Found'],
};

/** Header text as compared: lower case, letters and digits only (`Careers / Job Board Link` -> `careersjobboardlink`). */
export function headerKey(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

const ALIAS_INDEX: ReadonlyMap<string, ImportField> = new Map(
  (Object.entries(HEADER_ALIASES) as [ImportField, readonly string[]][]).flatMap(([field, aliases]) => aliases.map((a) => [headerKey(a), field] as const)),
);

const PROVINCE_NAMES: Readonly<Record<string, Province>> = {
  alberta: 'AB',
  britishcolumbia: 'BC',
  colombiebritannique: 'BC',
  manitoba: 'MB',
  newbrunswick: 'NB',
  nouveaubrunswick: 'NB',
  newfoundlandandlabrador: 'NL',
  newfoundland: 'NL',
  terreneuveetlabrador: 'NL',
  novascotia: 'NS',
  nouvelleecosse: 'NS',
  northwestterritories: 'NT',
  territoiresdunordouest: 'NT',
  nunavut: 'NU',
  ontario: 'ON',
  princeedwardisland: 'PE',
  ileduprinceedouard: 'PE',
  quebec: 'QC',
  saskatchewan: 'SK',
  yukon: 'YT',
  yukonterritory: 'YT',
  // Common abbreviations.
  bc: 'BC',
  alta: 'AB',
  ont: 'ON',
  que: 'QC',
  sask: 'SK',
  man: 'MB',
  nfld: 'NL',
  pei: 'PE',
  nwt: 'NT',
};

/** A province or territory as its 2-letter code; null when unknown. */
export function normalizeProvince(raw: string): Province | null {
  const t = raw.trim();
  if (t === '') return null;
  const upper = t.toUpperCase();
  if ((PROVINCES as readonly string[]).includes(upper)) return upper as Province;
  const key = t
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z]/g, '');
  return PROVINCE_NAMES[key] ?? null;
}

/**
 * B5-B06: invisible characters a spreadsheet cell must not carry into stored text: C0 / C1 controls
 * (whitespace is collapsed before this runs), bidi embeddings / overrides / isolates / marks, and
 * zero-width characters (including the soft hyphen and BOM).
 */
// eslint-disable-next-line no-control-regex
const INVISIBLE_RE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;

/** Cell text as stored: whitespace collapsed to one space, invisible characters removed, trimmed. */
export function cleanCellText(raw: string): string {
  return raw.replace(/\s+/g, ' ').replace(INVISIBLE_RE, '').replace(/ {2,}/g, ' ').trim();
}

/** Display name: {@link cleanCellText} (`' PYTHIAN SERVICES INC.'` -> `PYTHIAN SERVICES INC.`), at most 300 chars. */
export function cleanCompanyName(raw: string): string {
  return cleanCellText(raw).slice(0, 300).trim();
}

export interface ImportRow {
  /** Position among all data rows read (0-based; stable for one parse). */
  index: number;
  sheet: string;
  name: string;
  nameKey: string;
  province: Province | null;
  city: string | null;
  /** The careers link as given (text or hyperlink target); null when empty. */
  careers: string | null;
  website: string | null;
  linkType: string | null;
  techJobs: number | null;
  /** From a "not verified" sheet: planned off. */
  off: boolean;
}

export interface SkippedSheet {
  sheet: string;
  reason: 'summary' | 'no_header' | 'duplicate_of_all' | 'empty';
}

export interface ParsedImport {
  sheetsRead: string[];
  skipped: SkippedSheet[];
  rows: ImportRow[];
  /** Rows dropped because they had no company name. */
  nameless: number;
}

export class ImportTooLargeError extends Error {
  constructor(readonly rows: number) {
    super(`more than ${IMPORT_MAX_DATA_ROWS} data rows`);
    this.name = 'ImportTooLargeError';
  }
}

const cellText = (c: SheetCell | undefined): string => (c === undefined ? '' : typeof c === 'string' ? c : c.text);

/** A link cell: the hyperlink target when the shown text is not itself a link (`Careers` -> its URL). */
function linkText(c: SheetCell | undefined): string {
  if (c === undefined) return '';
  if (typeof c === 'string') return c;
  const text = c.text.trim();
  if (/^(https?:\/\/|www\.)/i.test(text)) return text;
  return /^https?:\/\//i.test(c.link.trim()) ? c.link.trim() : text;
}

type ColumnMap = Partial<Record<ImportField, number>>;

/** The header row (index) and column of each field, or null when the sheet has no usable header. */
export function findHeader(rows: readonly SheetCell[][]): { row: number; columns: ColumnMap } | null {
  for (let r = 0; r < Math.min(rows.length, HEADER_SEARCH_ROWS); r++) {
    const columns: ColumnMap = {};
    rows[r]!.forEach((cell, col) => {
      const field = ALIAS_INDEX.get(headerKey(cellText(cell)));
      if (field !== undefined && columns[field] === undefined) columns[field] = col;
    });
    if (columns.name !== undefined && (columns.careers !== undefined || columns.website !== undefined)) return { row: r, columns };
  }
  return null;
}

const isSummary = (name: string) => /summary/i.test(name);
const isNotVerified = (name: string) => /not[\s_-]*verified/i.test(name);
const isAll = (name: string) => /^\s*all\b/i.test(name);

interface SheetRows {
  sheet: string;
  off: boolean;
  rows: Omit<ImportRow, 'index'>[];
  nameless: number;
}

function optional(text: string, max: number): string | null {
  const t = cleanCellText(text);
  return t === '' ? null : t.slice(0, max);
}

function readSheet(sheet: RawSheet, header: { row: number; columns: ColumnMap }, off: boolean): SheetRows {
  const c = header.columns;
  const out: SheetRows = { sheet: sheet.name, off, rows: [], nameless: 0 };
  for (const cells of sheet.rows.slice(header.row + 1)) {
    const at = (f: ImportField) => (c[f] === undefined ? undefined : cells[c[f]]);
    const name = cleanCompanyName(cellText(at('name')));
    const nameKey = companyNameKey(name);
    if (name === '' || nameKey === '') {
      out.nameless++;
      continue;
    }
    const tech = Number(cellText(at('techJobs')).trim());
    out.rows.push({
      sheet: sheet.name,
      name,
      nameKey,
      province: normalizeProvince(cellText(at('province'))),
      city: optional(cellText(at('city')), 100),
      careers: optional(linkText(at('careers')), 2048 * 2),
      website: optional(linkText(at('website')), 2048 * 2),
      linkType: optional(cellText(at('linkType')), 40),
      techJobs: cellText(at('techJobs')).trim() !== '' && Number.isFinite(tech) ? tech : null,
      off,
    });
  }
  return out;
}

/** Row identity for the "per-province sheet duplicates All" check. */
const contentKey = (r: Omit<ImportRow, 'index'>) => JSON.stringify([r.nameKey, r.careers, r.website, r.province, r.city]);

/** Parses the extracted sheets into company rows (see the module comment). */
export function parseSheets(sheets: readonly RawSheet[]): ParsedImport {
  const skipped: SkippedSheet[] = [];
  const candidates: SheetRows[] = [];
  for (const sheet of sheets) {
    if (isSummary(sheet.name) && !isNotVerified(sheet.name)) {
      skipped.push({ sheet: sheet.name, reason: 'summary' });
      continue;
    }
    if (sheet.rows.length === 0) {
      skipped.push({ sheet: sheet.name, reason: 'empty' });
      continue;
    }
    const header = findHeader(sheet.rows);
    if (!header) {
      skipped.push({ sheet: sheet.name, reason: 'no_header' });
      continue;
    }
    candidates.push(readSheet(sheet, header, isNotVerified(sheet.name)));
  }

  const all = candidates.find((s) => isAll(s.sheet) && !s.off);
  const read: SheetRows[] = [];
  if (all) {
    const inAll = new Set(all.rows.map(contentKey));
    for (const s of candidates) {
      if (s !== all && !s.off && s.rows.every((r) => inAll.has(contentKey(r)))) {
        skipped.push({ sheet: s.sheet, reason: 'duplicate_of_all' });
        continue;
      }
      read.push(s);
    }
  } else {
    read.push(...candidates);
  }

  const total = read.reduce((n, s) => n + s.rows.length, 0);
  if (total > IMPORT_MAX_DATA_ROWS) throw new ImportTooLargeError(total);
  const rows: ImportRow[] = [];
  for (const s of read) for (const r of s.rows) rows.push({ ...r, index: rows.length });
  return { sheetsRead: read.map((s) => s.sheet), skipped, rows, nameless: read.reduce((n, s) => n + s.nameless, 0) };
}
