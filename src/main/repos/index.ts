import type { RozgarOrm } from '../db/client';
import { createDbAppliedHistory, type AppliedHistory } from './applied';
import { createBoardBacklogRepo, createCompanyRepo, type BoardBacklogRepo, type CompanyRepo } from './companies';
import { createJobRepo, type JobRepo } from './jobs';
import { createRunRepo, type RunRepo } from './runs';
import { createProbeRepo, createQuotaRepo, createValidatorRepo, type ProbeRepo, type QuotaRepo, type ValidatorRepo } from './sources';

export { createDbAppliedHistory, type AppliedEntry, type AppliedHistory } from './applied';
export {
  BOARD_ATS_TYPES,
  createBoardBacklogRepo,
  createCompanyRepo,
  type BacklogEntry,
  type BoardBacklogRepo,
  type UpsertBoardOptions,
  type ActiveBoard,
  type BoardAtsType,
  type BoardInput,
  type CompanyRepo,
  type CompanyFillable,
  type CompanyWatchPatch,
  type EmployerInput,
  type UpsertResult,
  type WatchedCompanyInput,
} from './companies';
export {
  WATCH_PAGE_MAX_LINES,
  capAlertLines,
  createImportBatchRepo,
  createRobotsCacheRepo,
  createWatchAlertRepo,
  createWatchlistRepos,
  createWatchPageRepo,
  type ImportBatch,
  type ImportBatchRepo,
  type NewWatchAlert,
  type RobotsCacheEntry,
  type RobotsCacheRepo,
  type WatchAlertListOptions,
  type WatchAlertRepo,
  type WatchlistRepos,
  type WatchPageRepo,
  type WatchPageState,
  type WatchPageUpdate,
} from './watchlist';
export { createJobRepo, toJobRecord, type JobRepo, type JobUpsertInput, type JobUpsertResult, type QueueCandidate } from './jobs';
export { createRunRepo, type AcquireResult, type RunFinish, type RunRepo, type RunState, type RunTrigger } from './runs';
export {
  createProbeRepo,
  createQuotaRepo,
  createValidatorRepo,
  utcDay,
  type ProbeRepo,
  type ProbeResult,
  type QuotaRepo,
  type QuotaState,
  type ValidatorRepo,
  type Validators,
} from './sources';

/** Every discovery repository over one ORM. */
export interface DiscoveryRepos {
  companies: CompanyRepo;
  jobs: JobRepo;
  runs: RunRepo;
  validators: ValidatorRepo;
  quota: QuotaRepo;
  probes: ProbeRepo;
  applied: AppliedHistory;
  /** Boards waiting for registry growth budget (B2-B11). */
  backlog: BoardBacklogRepo;
}

/** `now` is the clock for the job age limit in `jobs.list` (tests pin it). */
export function createDiscoveryRepos(orm: RozgarOrm, options: { now?: () => Date } = {}): DiscoveryRepos {
  return {
    companies: createCompanyRepo(orm),
    jobs: createJobRepo(orm, options),
    runs: createRunRepo(orm),
    validators: createValidatorRepo(orm),
    quota: createQuotaRepo(orm),
    probes: createProbeRepo(orm),
    applied: createDbAppliedHistory(orm),
    backlog: createBoardBacklogRepo(orm),
  };
}
