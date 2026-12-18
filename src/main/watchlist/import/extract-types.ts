/**
 * Messages of the import's sheet extraction, which runs in the tracker's ExcelJS worker
 * (`src/main/tracker/excel-host.ts`, B2-02): plain structured-cloneable data only.
 */

/** A cell as text; a hyperlink cell also carries its target (the parser decides which to use). */
export type SheetCell = string | { text: string; link: string };

export interface RawSheet {
  /** Sheet name (cut to 100 chars); `CSV` for a CSV / TSV file. */
  name: string;
  /** Rows in sheet order (empty rows dropped), each cell as text, at most `maxColumns` cells. */
  rows: SheetCell[][];
}

export interface SheetsLimits {
  /** Sheets in the workbook at most (more: `too_large`). */
  maxSheets: number;
  /** Rows (all sheets together) at most (more: `too_large`). */
  maxRows: number;
  /** Cells read per row. */
  maxColumns: number;
  /** Every cell's text is cut to this many characters. */
  maxCellChars: number;
}

export interface SheetsRequest {
  op: 'sheets';
  kind: 'xlsx' | 'csv' | 'tsv';
  data: Uint8Array;
  limits: SheetsLimits;
}

export type SheetsOutcome = { status: 'corrupt' } | { status: 'too_large' } | { status: 'ok'; sheets: RawSheet[] };
