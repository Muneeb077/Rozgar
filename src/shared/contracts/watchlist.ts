import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema, ProvinceSchema, ShortTextSchema } from './common';
import {
  AtsTypeSchema,
  BoardSlugSchema,
  CompanyCitySchema,
  CompanySchema,
  PolledAtsTypeSchema,
  WatchModeSchema,
  WatchStatusReasonSchema,
  WatchStatusSchema,
  WatchUrlSchema,
} from './company';

/**
 * Company watchlist contracts (M5): the spreadsheet import (preview, then commit), the watchlist
 * table and the careers-page change alerts. Watch modes, statuses, reasons and the board identity
 * rules live in `company.ts`; the `watchlist` settings section in `settings.ts`.
 */

const CountSchema = z.number().int().min(0);

/** An opaque paging cursor made by main; the renderer only sends back what it received. */
export const WatchlistCursorSchema = z.string().min(1).max(500);

/** Page size bounds of `watchlist.list` and `watchlist.alerts.list`. */
export const WATCHLIST_MAX_PAGE = 200;
export const WATCHLIST_DEFAULT_PAGE = 50;

// ---------------------------------------------------------------------------------------------
// Watchlist entries
// ---------------------------------------------------------------------------------------------

/** A board found for a `page` company (a redirect to, or an embed of, an API board; M5-3). */
export const SuggestedBoardSchema = z
  .object({
    atsType: PolledAtsTypeSchema,
    boardSlug: BoardSlugSchema,
  })
  .strict();
export type SuggestedBoard = z.infer<typeof SuggestedBoardSchema>;

/**
 * One row of the Watchlist table: the company's watch fields plus what the watcher knows.
 * `lastCheckedAt` is the last careers-page check for `page` companies and the last board poll
 * (`company.last_polled_at`) for `board` companies.
 */
export const WatchlistEntrySchema = CompanySchema.pick({
  id: true,
  name: true,
  atsType: true,
  boardSlug: true,
  careersUrl: true,
  website: true,
  province: true,
  city: true,
  watchMode: true,
  enabled: true,
  watchStatus: true,
  watchStatusReason: true,
  archivedAt: true,
  importBatchId: true,
}).extend({
  lastCheckedAt: IsoDateTimeSchema.nullable(),
  /** Undismissed alerts of this company. */
  unreadAlerts: CountSchema,
  suggestedBoard: SuggestedBoardSchema.nullable(),
});
export type WatchlistEntry = z.infer<typeof WatchlistEntrySchema>;

/** `watchlist.list` filters and paging. Omitted filters mean "any". */
export const WatchlistQuerySchema = z
  .object({
    province: ProvinceSchema.optional(),
    mode: WatchModeSchema.optional(),
    atsType: AtsTypeSchema.optional(),
    status: WatchStatusSchema.optional(),
    enabled: z.boolean().optional(),
    /** Case-insensitive substring of the name or careers URL. */
    q: z.string().trim().max(200).optional(),
    limit: z.number().int().min(1).max(WATCHLIST_MAX_PAGE).default(WATCHLIST_DEFAULT_PAGE),
    cursor: WatchlistCursorSchema.optional(),
  })
  .strict();
export type WatchlistQuery = z.infer<typeof WatchlistQuerySchema>;

/** Counts over the whole watchlist (not only this page); `matching` applies the query's filters. */
export const WatchlistTotalsSchema = z
  .object({
    matching: CountSchema,
    all: CountSchema,
    board: CountSchema,
    page: CountSchema,
    needsReview: CountSchema,
    unreachable: CountSchema,
    off: CountSchema,
  })
  .strict();
export type WatchlistTotals = z.infer<typeof WatchlistTotalsSchema>;

export const WatchlistListResultSchema = z.object({
  entries: z.array(WatchlistEntrySchema).max(WATCHLIST_MAX_PAGE),
  nextCursor: WatchlistCursorSchema.nullable(),
  totals: WatchlistTotalsSchema,
});
export type WatchlistListResult = z.infer<typeof WatchlistListResultSchema>;

/**
 * `watchlist.update`: the user's on/off switch, or a new careers link. Main re-classifies a new link
 * (M5-1): a page may become a board. At least one field is required.
 */
export const WatchlistUpdateSchema = z
  .object({
    companyId: IdSchema,
    enabled: z.boolean().optional(),
    careersUrl: WatchUrlSchema.optional(),
  })
  .strict()
  .refine((u) => u.enabled !== undefined || u.careersUrl !== undefined, {
    message: 'nothing to update',
    path: ['enabled'],
  });
export type WatchlistUpdate = z.infer<typeof WatchlistUpdateSchema>;

/**
 * `watchlist.remove`: takes companies off the watchlist. Rozgar stops polling and watching them,
 * hides their postings (jobs already applied to stay) and never adds them back from job ads.
 * Importing the company again restores it.
 */
export const WatchlistRemoveSchema = z
  .object({
    companyIds: z.array(IdSchema).min(1).max(WATCHLIST_MAX_PAGE),
  })
  .strict();
export type WatchlistRemove = z.infer<typeof WatchlistRemoveSchema>;

export const WatchlistSummarySchema = z
  .object({
    unreadAlerts: CountSchema,
    needsReview: CountSchema,
    /** The last finished careers-page watcher run; null before the first. */
    lastRunAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type WatchlistSummary = z.infer<typeof WatchlistSummarySchema>;

// ---------------------------------------------------------------------------------------------
// Change alerts
// ---------------------------------------------------------------------------------------------

/** At most this many new lines per alert, each at most this long (longer lines are cut by main). */
export const WATCH_ALERT_MAX_LINES = 10;
export const WATCH_ALERT_MAX_LINE_CHARS = 200;

/**
 * "Acme's careers page has new tech mentions": new lines of a careers page that mention tech roles
 * (M5-3). Plain text only; the renderer never renders it as HTML. No job is created from an alert.
 */
export const WatchAlertSchema = z.object({
  id: IdSchema,
  companyId: IdSchema,
  companyName: ShortTextSchema,
  province: ProvinceSchema.nullable(),
  city: CompanyCitySchema.nullable(),
  /** The page that changed (opened only through `watchlist.openPage`, which uses the stored URL). */
  url: WatchUrlSchema,
  detectedAt: IsoDateTimeSchema,
  lines: z.array(z.string().min(1).max(WATCH_ALERT_MAX_LINE_CHARS)).max(WATCH_ALERT_MAX_LINES),
  dismissedAt: IsoDateTimeSchema.nullable(),
});
export type WatchAlert = z.infer<typeof WatchAlertSchema>;

export const WatchAlertListQuerySchema = z
  .object({
    includeDismissed: z.boolean().default(false),
    limit: z.number().int().min(1).max(WATCHLIST_MAX_PAGE).default(WATCHLIST_DEFAULT_PAGE),
    cursor: WatchlistCursorSchema.optional(),
  })
  .strict();
export type WatchAlertListQuery = z.infer<typeof WatchAlertListQuerySchema>;

/** Newest first. */
export const WatchAlertListResultSchema = z.object({
  alerts: z.array(WatchAlertSchema).max(WATCHLIST_MAX_PAGE),
  nextCursor: WatchlistCursorSchema.nullable(),
});
export type WatchAlertListResult = z.infer<typeof WatchAlertListResultSchema>;

export const MAX_DISMISS_IDS = 500;

/** Dismiss some alerts by id, or every undismissed one. */
export const WatchAlertDismissSchema = z.union([
  z.object({ ids: z.array(IdSchema).min(1).max(MAX_DISMISS_IDS) }).strict(),
  z.object({ all: z.literal(true) }).strict(),
]);
export type WatchAlertDismiss = z.infer<typeof WatchAlertDismissSchema>;

// ---------------------------------------------------------------------------------------------
// Import (preview, then commit)
// ---------------------------------------------------------------------------------------------

/** Review rows sent in one preview (the rest are only counted in `counts.needsReview`). */
export const IMPORT_MAX_REVIEW_ROWS = 2000;
/** Sample of the "not verified" rows shown in the preview. */
export const IMPORT_MAX_OFF_SAMPLE = 50;
/** Sheets an import reads at most. */
export const IMPORT_MAX_SHEETS = 30;

/** A row's id within one pending import (assigned by main; meaningless outside its token). */
export const ImportRowIdSchema = z.number().int().min(0).max(10_000_000);
export type ImportRowId = z.infer<typeof ImportRowIdSchema>;

/** Opaque random id of the parsed import kept in main; the renderer never sends rows back. */
export const ImportTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{16,128}$/, 'invalid import token');

/** The picked file's base name only (never a directory). */
export const ImportFileNameSchema = z
  .string()
  .min(1)
  .max(255)
  .refine((name) => !/[/\\]/.test(name), { message: 'file name only, no directories' });

/**
 * A row the importer did not plan as `board` / `page` without asking. `url` is the raw link as the
 * spreadsheet gave it (display text only; it may be junk and is never fetched or opened).
 */
export const ImportReviewRowSchema = z
  .object({
    rowId: ImportRowIdSchema,
    name: ShortTextSchema,
    province: ProvinceSchema.nullable(),
    url: z.string().max(2048).nullable(),
    reason: WatchStatusReasonSchema,
    /** What a ticked row becomes on commit. */
    plannedMode: WatchModeSchema,
    plannedAts: AtsTypeSchema,
  })
  .strict();
export type ImportReviewRow = z.infer<typeof ImportReviewRowSchema>;

/** A "Not Verified" row (planned off unless the commit sets `includeOff`). */
export const ImportOffRowSchema = z
  .object({
    rowId: ImportRowIdSchema,
    name: ShortTextSchema,
    province: ProvinceSchema.nullable(),
    url: z.string().max(2048).nullable(),
  })
  .strict();
export type ImportOffRow = z.infer<typeof ImportOffRowSchema>;

export const ImportCountsSchema = z
  .object({
    /** Distinct API boards per ATS (types without an API stay 0). */
    board: z.record(AtsTypeSchema, CountSchema),
    /** Distinct careers pages to watch for changes. */
    page: CountSchema,
    needsReview: CountSchema,
    off: CountSchema,
    /** Rows merged into another row of this import. */
    duplicates: CountSchema,
    /** Rows matching a company already in the registry (merged on commit). */
    alreadyKnown: CountSchema,
  })
  .strict();
export type ImportCounts = z.infer<typeof ImportCountsSchema>;

export const ImportPreviewSchema = z
  .object({
    token: ImportTokenSchema,
    fileName: ImportFileNameSchema,
    sheetsRead: z.array(z.string().max(100)).max(IMPORT_MAX_SHEETS),
    totalRows: CountSchema,
    distinctLinks: CountSchema,
    counts: ImportCountsSchema,
    reviewRows: z.array(ImportReviewRowSchema).max(IMPORT_MAX_REVIEW_ROWS),
    /** How many rows are planned off. */
    offRows: CountSchema,
    offSample: z.array(ImportOffRowSchema).max(IMPORT_MAX_OFF_SAMPLE),
  })
  .strict();
export type ImportPreview = z.infer<typeof ImportPreviewSchema>;

/** `watchlist.import.pick` output: the preview, or `{ cancelled: true }` when the dialog was cancelled. */
export const ImportPickResultSchema = z.union([ImportPreviewSchema, z.object({ cancelled: z.literal(true) }).strict()]);
export type ImportPickResult = z.infer<typeof ImportPickResultSchema>;

export const ImportCommitRequestSchema = z
  .object({
    token: ImportTokenSchema,
    /** Review rows the user ticked ("include anyway"). */
    includeRowIds: z.array(ImportRowIdSchema).max(IMPORT_MAX_REVIEW_ROWS),
    /** Also switch on the "Not Verified" rows. */
    includeOff: z.boolean(),
  })
  .strict();
export type ImportCommitRequest = z.infer<typeof ImportCommitRequestSchema>;

/** `watchlist.import.commit` result. Named apart from content's `ImportResult`. */
export const WatchlistImportResultSchema = z
  .object({
    batchId: IdSchema,
    /** New companies. */
    added: CountSchema,
    /** Existing companies whose empty fields were filled. */
    merged: CountSchema,
    /** Rows not imported (review rows left unticked, duplicates, invalid). */
    skipped: CountSchema,
    /** Companies added switched off ("Not Verified" without `includeOff`). */
    off: CountSchema,
  })
  .strict();
export type WatchlistImportResult = z.infer<typeof WatchlistImportResultSchema>;
