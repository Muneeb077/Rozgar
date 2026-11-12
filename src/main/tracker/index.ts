/**
 * Tracker.xlsx sync (M1-5). Plain services; wiring (settings folder, discovery read-back, apply
 * append) happens in M2/M3.
 */
export {
  createTrackerService,
  isCloudSyncedPath,
  TrackerRowInputSchema,
  DEFAULT_RETRY_DELAYS_MS,
  DEFAULT_MAX_TRACKER_BYTES,
  type AppendAppliedResult,
  type EnsureWorkbookResult,
  type ReadStatusesResult,
  type TrackerFailure,
  type TrackerFailureReason,
  type TrackerOk,
  type TrackerResult,
  type TrackerRowInput,
  type TrackerService,
  type TrackerServiceDeps,
  type TrackerStatusInfo,
  type TrackerWarning,
  type TrackerWarningCode,
} from './service';
export {
  TRACKER_COLUMNS,
  TRACKER_FILE_NAME,
  TRACKER_NUMBERS_NAME,
  ROZGAR_ID_RE,
  trackerRowIdFor,
  type TrackerStatus,
} from './columns';
export type { TrackerIssue, TrackerIssueKind } from './workbook';
export { createNodeTrackerFs, type TrackerFs, type TrackerFileStat } from './fs';
export { checkZipBomb, DEFAULT_ZIP_LIMITS, type ZipCheck, type ZipLimits } from './zip-guard';
export { resolveTrackerWorker, TRACKER_WORKER_FILE, type ExcelWorkerOptions } from './excel-host';
