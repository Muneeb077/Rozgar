/**
 * Messages between the tracker service (main thread) and the tracker worker. Everything here is
 * structured-cloneable (Map, Date, Uint8Array are fine).
 */
import type { SheetsOutcome, SheetsRequest } from '../watchlist/import/extract-types';
import type { ReadResult, TrackerRowData } from './workbook';

export type WorkerWarningCode = 'sheet_added' | 'columns_added' | 'text_truncated' | 'unrecognised_rows' | 'no_tracker_sheet' | 'columns_missing';

export interface WorkerWarning {
  code: WorkerWarningCode;
  message: string;
}

export type ExcelRequest =
  | { op: 'read'; data: Uint8Array }
  | {
      op: 'modify';
      /** The current file, or null to create a new tracker. */
      data: Uint8Array | null;
      nowMs: number;
      mutation: { kind: 'ensure' } | { kind: 'append'; row: TrackerRowData };
    }
  /** M5-1: generic parse entry point, every sheet's cells as text (the watchlist import). */
  | SheetsRequest;

export type ReadOutcome = { status: 'corrupt' } | { status: 'ok'; warnings: WorkerWarning[]; read: ReadResult };

export type ModifyOutcome =
  | { status: 'corrupt' }
  | {
      status: 'ok';
      warnings: WorkerWarning[];
      result: { created: boolean; appended: boolean; row: number };
      /** The workbook to write, or null when nothing changed. */
      buffer: Uint8Array | null;
    };

export type ExcelResponse = ReadOutcome | ModifyOutcome | SheetsOutcome;

export interface WorkerEnvelope {
  id: number;
  request: ExcelRequest;
}

export interface WorkerReply {
  id: number;
  response: ExcelResponse;
}
