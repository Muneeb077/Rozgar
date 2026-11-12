/**
 * Cell-value hygiene for Tracker.xlsx: XML-safe text, formula-injection defence, Excel's cell-length
 * limit, and reading cell values back as plain text whatever shape the user's edits gave them.
 */
import type { CellValue } from 'exceljs';

/** Excel's maximum number of characters in one cell. */
export const EXCEL_MAX_CELL_CHARS = 32_767;
export const TRUNCATION_MARKER = '\n… [truncated by Rozgar: open the job link for the full text]';

/** Characters that make a spreadsheet treat a cell as a formula (OWASP CSV-injection list). */
const FORMULA_START = /^[=+\-@\t\r]/;
/** XML 1.0 forbids these control characters; a lone surrogate also corrupts the sheet XML. */
// eslint-disable-next-line no-control-regex
const XML_INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export function stripXmlInvalid(s: string): string {
  return s.replace(XML_INVALID, '');
}

/**
 * Prefixes `'` when the text, after leading whitespace, starts with `= + - @` (or a tab/CR), so it stays
 * literal text in Excel, Numbers and any CSV export.
 */
export function defuseFormula(s: string): string {
  return FORMULA_START.test(s.replace(/^[ \u00A0]+/, '')) ? `'${s}` : s;
}

/** Cuts `s` to `max` characters (marker included) without splitting a surrogate pair. */
export function truncateCell(s: string, max = EXCEL_MAX_CELL_CHARS, marker = TRUNCATION_MARKER): { text: string; truncated: boolean } {
  if (s.length <= max) return { text: s, truncated: false };
  let cut = Math.max(0, max - marker.length);
  const code = s.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  return { text: s.slice(0, cut) + marker, truncated: true };
}

/** The full pipeline for a text cell Rozgar writes. */
export function safeCellText(input: string, max = EXCEL_MAX_CELL_CHARS): { text: string; truncated: boolean } {
  return truncateCell(defuseFormula(stripXmlInvalid(input)), max);
}

/** Returns `url` if it is a well-formed https URL Excel can hold as a hyperlink, else null. */
export function safeHyperlink(url: string): string | null {
  if (url.length > 2000) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

/** Plain text of any cell value (rich text, hyperlink, formula result, number, date, ...). */
export function cellText(value: CellValue | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) return value.richText.map((r) => r.text ?? '').join('');
    if ('formula' in value || 'sharedFormula' in value) {
      const result = (value as { result?: unknown }).result;
      return result === undefined || (typeof result === 'object' && result !== null && !(result instanceof Date))
        ? ''
        : cellText(result as CellValue);
    }
    if ('text' in value) return cellText((value as { text: CellValue }).text);
    if ('error' in value) return '';
  }
  return '';
}
