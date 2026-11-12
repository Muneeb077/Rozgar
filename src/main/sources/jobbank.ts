import {
  CompanyCandidateSchema,
  HttpsUrlSchema,
  companyNameKey,
  type CompanyCandidate,
  type CompanySource,
  type SourceContext,
} from '../../shared/contracts';
import { inlineText } from '../pipeline/html';
import { foldWords } from '../pipeline/text';
import { classifyStatus, classifyThrown, makeError, type SourceError } from './core';
import { detectBoard } from './board-slug';

/**
 * Job Bank employer discovery (SYSTEM_DESIGN §2, "employer discovery only"): the monthly open-data CSV
 * of Job Bank postings from open.canada.ca is parsed into employer `CompanyCandidate`s. Candidates have
 * `atsType: 'other'` and no slug unless a row links to a Greenhouse/Lever/Ashby board; M2 probes the
 * rest for public boards. The CSV is parsed record by record (no line array, no full-table copy), and
 * input bytes, rows, field sizes and candidates are all capped.
 */

export interface JobBankSourceOptions {
  /** The month's CSV resource URL on open.canada.ca. */
  csvUrl: string;
  /** Characters of CSV processed (default 64 MiB); the rest is ignored and `truncated` is set. */
  maxChars?: number;
  /** Data rows processed (default 500k). */
  maxRows?: number;
  /** Candidates returned, most frequent employers first (default 20k). */
  maxCompanies?: number;
  timeoutMs?: number;
}

export interface JobBankReport {
  companies: CompanyCandidate[];
  errors: SourceError[];
  rowsRead: number;
  /** Rows without a usable employer name. */
  rowsSkipped: number;
  /** Input or row cap reached: the candidate list is from a prefix of the file. */
  truncated: boolean;
  cancelled: boolean;
}

export interface ReportingCompanySource extends CompanySource {
  fetchWithReport(ctx: SourceContext): Promise<JobBankReport>;
}

const MAX_FIELD_CHARS = 20_000;
const MAX_FIELDS = 500;

/** Header names (folded) of the employer column, in order of preference; EN, FR and bilingual headers. */
const EMPLOYER_HEADERS = [
  'employer operating name',
  'employer name',
  'employer',
  'employer legal name',
  'nom de l employeur',
  'nom de l employeur exploitant',
  'employeur',
  'employer name nom de l employeur',
  'employer nom de l employeur',
];
/** Columns that may carry an apply / employer URL. */
const URL_HEADERS = ['apply url', 'application url', 'employer website', 'website', 'url', 'job posting url', 'site web'];

const PLACEHOLDER_NAMES = /^(n\s*\/?\s*a|none|null|nil|unknown|confidential|anonymous|undisclosed|private|not specified|non specifie|confidentiel|-+|\.+|\?+)$/i;

/**
 * RFC 4180 records from `text` (quoted fields, doubled quotes, CRLF/LF, newlines inside quotes).
 * Fields longer than `MAX_FIELD_CHARS` are cut; records with more than `MAX_FIELDS` fields are cut.
 */
export function* csvRecords(text: string, delimiter: string): Generator<string[]> {
  const n = text.length;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (i < n) {
    const record: string[] = [];
    for (;;) {
      let field = '';
      if (text[i] === '"') {
        i++;
        for (;;) {
          const q = text.indexOf('"', i);
          if (q === -1) {
            field += text.slice(i, Math.min(n, i + MAX_FIELD_CHARS));
            i = n;
            break;
          }
          if (field.length < MAX_FIELD_CHARS) field += text.slice(i, Math.min(q, i + MAX_FIELD_CHARS - field.length));
          if (text[q + 1] === '"') {
            if (field.length < MAX_FIELD_CHARS) field += '"';
            i = q + 2;
            continue;
          }
          i = q + 1;
          break;
        }
        // Skip anything between the closing quote and the next delimiter / line end.
        while (i < n && text[i] !== delimiter && text[i] !== '\n' && text[i] !== '\r') i++;
      } else {
        let j = i;
        while (j < n && text[j] !== delimiter && text[j] !== '\n' && text[j] !== '\r') j++;
        field = text.slice(i, Math.min(j, i + MAX_FIELD_CHARS));
        i = j;
      }
      if (record.length < MAX_FIELDS) record.push(field);
      if (i < n && text[i] === delimiter) {
        i++;
        continue;
      }
      break;
    }
    if (text[i] === '\r') i++;
    if (text[i] === '\n') i++;
    if (!(record.length === 1 && record[0] === '')) yield record;
  }
}

/** Delimiter of the header line: comma, tab or semicolon, whichever occurs most outside quotes. */
export function detectDelimiter(text: string): string {
  const end = text.search(/\r?\n/);
  const header = text.slice(0, end === -1 ? Math.min(text.length, 10_000) : Math.min(end, 10_000));
  let inQuotes = false;
  const counts: Record<string, number> = { ',': 0, '\t': 0, ';': 0 };
  for (const ch of header) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch in counts) counts[ch] = (counts[ch] ?? 0) + 1;
  }
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? ',';
}

function findColumn(header: readonly string[], names: readonly string[]): number {
  const folded = header.map((h) => foldWords(h));
  for (const name of names) {
    const i = folded.indexOf(name);
    if (i !== -1) return i;
  }
  return -1;
}

/** Parses Job Bank CSV text into employer candidates. Pure (exported for tests). */
export function parseJobBankCsv(
  text: string,
  limits: { maxChars?: number; maxRows?: number; maxCompanies?: number } = {},
): Omit<JobBankReport, 'errors' | 'cancelled'> & { error: string | null } {
  const maxChars = limits.maxChars ?? 64 * 1024 * 1024;
  let truncated = false;
  let input = text;
  if (input.length > maxChars) {
    // Cut at the last line break inside the cap so no half record is parsed.
    const cut = input.lastIndexOf('\n', maxChars);
    input = input.slice(0, cut > 0 ? cut : maxChars);
    truncated = true;
  }
  const maxRows = limits.maxRows ?? 500_000;
  const maxCompanies = limits.maxCompanies ?? 20_000;
  const records = csvRecords(input, detectDelimiter(input));
  const first = records.next();
  if (first.done) return { companies: [], rowsRead: 0, rowsSkipped: 0, truncated, error: 'empty file' };
  const header = first.value;
  const employerCol = findColumn(header, EMPLOYER_HEADERS);
  if (employerCol === -1) {
    // Fallback: any header that mentions an employer / employeur.
    const loose = header.findIndex((h) => /\bemploy(er|eur)\b/.test(foldWords(h)) && !/\b(id|number|numero|type|size|taille)\b/.test(foldWords(h)));
    if (loose === -1) return { companies: [], rowsRead: 0, rowsSkipped: 0, truncated, error: 'no employer column in header' };
    return collect(records, loose, findColumn(header, URL_HEADERS), maxRows, maxCompanies, truncated);
  }
  return collect(records, employerCol, findColumn(header, URL_HEADERS), maxRows, maxCompanies, truncated);
}

function collect(
  records: Generator<string[]>,
  employerCol: number,
  urlCol: number,
  maxRows: number,
  maxCompanies: number,
  truncatedInput: boolean,
): Omit<JobBankReport, 'errors' | 'cancelled'> & { error: null } {
  const byKey = new Map<string, { candidate: CompanyCandidate; count: number; order: number }>();
  let rowsRead = 0;
  let rowsSkipped = 0;
  let truncated = truncatedInput;
  for (const record of records) {
    if (rowsRead >= maxRows) {
      truncated = true;
      break;
    }
    rowsRead++;
    const name = inlineText(record[employerCol] ?? '', 300);
    const key = companyNameKey(name);
    if (name === '' || key === '' || PLACEHOLDER_NAMES.test(name.trim())) {
      rowsSkipped++;
      continue;
    }
    const existing = byKey.get(key);
    const board = urlCol === -1 ? null : detectBoard((record[urlCol] ?? '').trim());
    if (existing) {
      existing.count++;
      if (existing.candidate.boardSlug === null && board) existing.candidate = { ...existing.candidate, atsType: board.atsType, boardSlug: board.slug };
      continue;
    }
    // Cap distinct employers held in memory; frequency ordering is over the employers kept.
    if (byKey.size >= maxCompanies * 4) {
      truncated = true;
      continue;
    }
    const parsed = CompanyCandidateSchema.safeParse({ name, atsType: board?.atsType ?? 'other', boardSlug: board?.slug ?? null });
    if (!parsed.success) {
      rowsSkipped++;
      continue;
    }
    byKey.set(key, { candidate: parsed.data, count: 1, order: byKey.size });
  }
  const companies = [...byKey.values()]
    .sort((a, b) => b.count - a.count || a.order - b.order)
    .slice(0, maxCompanies)
    .map((e) => e.candidate);
  if (byKey.size > maxCompanies) truncated = true;
  return { companies, rowsRead, rowsSkipped, truncated, error: null };
}

export function createJobBankCompanySource(options: JobBankSourceOptions): ReportingCompanySource {
  const fetchWithReport = async (ctx: SourceContext): Promise<JobBankReport> => {
    const report: JobBankReport = { companies: [], errors: [], rowsRead: 0, rowsSkipped: 0, truncated: false, cancelled: false };
    const err = (kind: SourceError['kind'], message: string, status: number | null, retryable = false) =>
      report.errors.push(makeError('jobbank', 'csv', { kind, retryable, retryAfterSeconds: null, message }, status));
    if (!HttpsUrlSchema.safeParse(options.csvUrl).success) {
      err('invalid_input', 'Job Bank CSV URL must be a public https URL', null);
      return report;
    }
    if (ctx.signal.aborted) {
      report.cancelled = true;
      return report;
    }
    let res;
    try {
      res = await ctx.http.getText(options.csvUrl, {
        headers: { accept: 'text/csv, text/plain;q=0.9, */*;q=0.1' },
        signal: ctx.signal,
        timeoutMs: options.timeoutMs ?? 120_000,
      });
    } catch (e) {
      const problem = classifyThrown(e, ctx.signal);
      if (problem.kind === 'cancelled') report.cancelled = true;
      else report.errors.push(makeError('jobbank', 'csv', problem, null));
      return report;
    }
    if (res.status < 200 || res.status > 299) {
      report.errors.push(makeError('jobbank', 'csv', classifyStatus(res, ctx.now()), res.status));
      return report;
    }
    if (typeof res.body !== 'string') {
      err('invalid_response', 'response is not text', res.status, true);
      return report;
    }
    const limits: { maxChars?: number; maxRows?: number; maxCompanies?: number } = {};
    if (options.maxChars !== undefined) limits.maxChars = options.maxChars;
    if (options.maxRows !== undefined) limits.maxRows = options.maxRows;
    if (options.maxCompanies !== undefined) limits.maxCompanies = options.maxCompanies;
    const parsed = parseJobBankCsv(res.body, limits);
    if (parsed.error !== null) err('invalid_response', `CSV: ${parsed.error}`, res.status);
    report.companies = parsed.companies;
    report.rowsRead = parsed.rowsRead;
    report.rowsSkipped = parsed.rowsSkipped;
    report.truncated = parsed.truncated;
    return report;
  };
  return {
    id: 'jobbank',
    fetchWithReport,
    fetchCompanies: async (ctx) => (await fetchWithReport(ctx)).companies,
  };
}
