/**
 * The tracker's column whitelist (SECURITY §4.3). `Tracker.xlsx` is plaintext by design, so these seven
 * columns are the only values Rozgar ever writes to it: no phone, email, salary, work-auth or self-ID
 * data. Every write goes through `TRACKER_COLUMNS`; there is no code path that writes an arbitrary key.
 */
import { TRACKER_STATUSES } from '../../shared/contracts/application';

export type TrackerStatus = (typeof TRACKER_STATUSES)[number];

export const TRACKER_COLUMN_KEYS = ['date', 'company', 'position', 'jobLink', 'jobDescription', 'status', 'rozgarId'] as const;
export type TrackerColumnKey = (typeof TRACKER_COLUMN_KEYS)[number];

export interface TrackerColumn {
  key: TrackerColumnKey;
  header: string;
  /** Character width for a newly created sheet. */
  width: number;
  /** Other header spellings recognised when reading a sheet the user has edited. */
  aliases: readonly string[];
}

export const TRACKER_COLUMNS: readonly TrackerColumn[] = Object.freeze([
  { key: 'date', header: 'Date', width: 12, aliases: ['date applied', 'applied on'] },
  { key: 'company', header: 'Company', width: 24, aliases: ['employer', 'company name'] },
  { key: 'position', header: 'Position', width: 32, aliases: ['title', 'job title', 'role'] },
  { key: 'jobLink', header: 'Job Link', width: 40, aliases: ['link', 'url', 'job url', 'posting'] },
  { key: 'jobDescription', header: 'Job Description', width: 70, aliases: ['description'] },
  { key: 'status', header: 'Status', width: 14, aliases: [] },
  { key: 'rozgarId', header: 'Rozgar ID', width: 14, aliases: [] },
] as const satisfies readonly TrackerColumn[]);

export const TRACKER_FILE_NAME = 'Tracker.xlsx';
export const TRACKER_NUMBERS_NAME = 'Tracker.numbers';
/** Excel's owner file while the workbook is open (Windows and macOS). */
export const EXCEL_LOCK_FILE_NAME = `~$${TRACKER_FILE_NAME}`;
export const TRACKER_SHEET_NAME = 'Applications';

/** A Rozgar ID: short, no spaces, never starts with a formula character. */
export const ROZGAR_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** The Rozgar ID for an application (`application.trackerRowId`). */
export function trackerRowIdFor(applicationId: number): string {
  if (!Number.isSafeInteger(applicationId) || applicationId <= 0) throw new RangeError('invalid application id');
  return `RZ-${applicationId}`;
}

export const normalizeHeader = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');

const HEADER_LOOKUP: ReadonlyMap<string, TrackerColumnKey> = new Map(
  TRACKER_COLUMNS.flatMap((c) => [c.header, ...c.aliases].map((h) => [normalizeHeader(h), c.key] as const)),
);

/** Maps a header cell's text to one of our columns, or null for a user-added column. */
export function columnForHeader(text: string): TrackerColumnKey | null {
  return HEADER_LOOKUP.get(normalizeHeader(text)) ?? null;
}

const STATUS_LOOKUP: ReadonlyMap<string, TrackerStatus> = new Map(
  TRACKER_STATUSES.map((s) => [s.toLowerCase().replace(/\s+/g, ' '), s] as const),
);

/** Case/whitespace-tolerant match against the dropdown values; null for anything else. */
export function parseTrackerStatus(text: string): TrackerStatus | null {
  return STATUS_LOOKUP.get(text.trim().toLowerCase().replace(/\s+/g, ' ')) ?? null;
}
