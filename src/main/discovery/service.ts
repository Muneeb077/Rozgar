/**
 * Discovery run (SYSTEM_DESIGN §3.1): registry growth -> fetch every enabled source -> normalize ->
 * dedupe -> filter (settings filters, already applied, company cooldown) -> upsert jobs -> score new
 * jobs (injected `scoreJobs`, M2-2) -> fill the review queue up to the daily soft cap -> record the
 * run with per-source counters.
 *
 * Reliability rules:
 * - One source failing never fails the run; its failure is a `DiscoveryError` in the run history.
 * - One run at a time: the `discovery_run` running row is the lock (lease renewed while running).
 * - Board validators are stored only after the jobs they cover are in the DB, so a crash mid-run never
 *   turns into a 304 that hides postings for good.
 * - Rate limits / quotas pause a source (`source_quota.paused_until`) instead of hammering it.
 * - Cancellation stops fetching; what was already fetched is still stored, scoring is skipped.
 */
import { randomUUID } from 'node:crypto';
import {
  boardApiHost,
  DISCOVERY_SOURCE_IDS,
  isPolledAtsType,
  JobMatchSchema,
  POLLED_ATS_TYPES,
  type DiscoveryError,
  type DiscoveryRunSummary,
  type DiscoverySourceId,
  type DiscoverySourceRun,
  type DiscoveryStatus,
  type HttpClient,
  type Job,
  type JobFilter,
  type JobMatch,
  type JobRecord,
  type PolledAtsType,
  type SecretName,
  type Settings,
  type SourceContext,
} from '../../shared/contracts';
import type { Logger } from '../log/logger';
import { applyFilter, dedupeJobs } from '../pipeline';
import {
  API_BOARD_DEFAULTS,
  createAdzunaSource,
  createAshbySource,
  createGreenhouseSource,
  createJobBankCompanySource,
  createJoobleSource,
  createLeverSource,
  createRecruiteeSource,
  createSmartRecruitersSource,
  createWorkableSource,
  createWorkdaySource,
  toDiscoveryErrors,
  type ApiBoardOptions,
  type ApiBoardSource,
  type DetailBudget,
  type ReportingJobSource,
  type SourceError,
  type SourceFetchReport,
} from '../sources';
import type { AppliedHistory, BoardAtsType, DiscoveryRepos, Validators } from '../repos';
import { buildAppliedIndex, type AppliedIndex } from './applied-filter';
import {
  createGrowthBudget,
  drainBacklog,
  growFromJobs,
  importJobBankEmployers,
  MAX_NEW_BOARDS_PER_RUN,
  probeJobBankEmployers,
  renameFromBoardApi,
  seedRegistry,
  SEED_COMPANIES,
  type SeedCompany,
} from './registry';
import { adzunaSearches, joobleSearches } from './searches';

/**
 * Match scoring, provided by M2-2 (`scoreJobs`). Gets jobs that have no stored match yet; returns one
 * `JobMatch` per job it could score (missing entries stay unscored and are retried next run). It may
 * batch and cache internally. Job text is untrusted and must go to the LLM as `untrusted[]`.
 */
export type ScoreJobs = (jobs: readonly JobRecord[], options: { signal: AbortSignal }) => Promise<readonly JobMatch[]>;

export interface DiscoveryLimits {
  /** Run-lock lease, renewed every `leaseRenewMs` while the run is alive. */
  leaseMs: number;
  leaseRenewMs: number;
  /** Boards fetched in parallel per ATS (the HttpClient still rate-limits per host). */
  boardConcurrency: number;
  /** Aggregator request budgets: per UTC day and per run (free tiers are small; confirm on the portals). */
  adzunaDailyRequests: number;
  adzunaRunRequests: number;
  joobleDailyRequests: number;
  joobleRunRequests: number;
  aggregatorPagesPerSearch: number;
  /** Job Bank CSV is monthly; it is re-downloaded at most this often. */
  jobBankRefreshDays: number;
  /** Most frequent Job Bank employers stored for probing. */
  jobBankMaxEmployers: number;
  maxProbesPerRun: number;
  probeTtlDays: number;
  /** Unqueued `new` jobs younger than this stay queue candidates in later runs. */
  queueLookbackDays: number;
  maxQueueCandidates: number;
  /** Jobs sent to `scoreJobs` per run (bounds LLM cost). */
  maxScorePerRun: number;
  /**
   * A job the scorer failed on this many times (while others in the same call were scored) is not
   * sent again until the app restarts: a posting the model cannot handle must not cost GPU every run.
   */
  maxScoreAttempts: number;
  /** Pause after a 429 without Retry-After. */
  defaultPauseSeconds: number;
  /** Boards that may join (or return to) the registry per run, backlog first (B2-B11). */
  maxNewBoardsPerRun: number;
  /** Postings read per board; a board at the cap is never used to close postings (incomplete listing). */
  maxPostingsPerBoard: number;
  /** B2-04: consecutive successful polls of a board without the posting before it is `closed`. */
  closeAfterMissedPolls: number;
  /** M5-2 boards (SmartRecruiters, Workable, Recruitee, Workday): postings read per board. */
  apiBoardMaxPostings: number;
  /** M5-2 detail requests (SmartRecruiters, Workday) per board and per run; the rest wait for the next run. */
  maxDetailsPerBoard: number;
  maxDetailsPerRun: number;
  /** Minimum gap between two requests to one M5-2 board host; null = the adapter's own (1 s for Recruitee/Workday). */
  apiBoardMinIntervalMs: number | null;
}

export const DEFAULT_DISCOVERY_LIMITS: DiscoveryLimits = {
  leaseMs: 2 * 3_600_000,
  leaseRenewMs: 5 * 60_000,
  boardConcurrency: 5,
  adzunaDailyRequests: 50,
  adzunaRunRequests: 20,
  joobleDailyRequests: 20,
  joobleRunRequests: 10,
  aggregatorPagesPerSearch: 2,
  jobBankRefreshDays: 7,
  jobBankMaxEmployers: 5000,
  maxProbesPerRun: 25,
  probeTtlDays: 90,
  queueLookbackDays: 14,
  maxQueueCandidates: 1000,
  maxScorePerRun: 200,
  maxScoreAttempts: 3,
  defaultPauseSeconds: 3600,
  maxNewBoardsPerRun: MAX_NEW_BOARDS_PER_RUN,
  maxPostingsPerBoard: 2000,
  closeAfterMissedPolls: 2,
  apiBoardMaxPostings: API_BOARD_DEFAULTS.maxPostingsPerBoard,
  maxDetailsPerBoard: API_BOARD_DEFAULTS.maxDetailsPerBoard,
  maxDetailsPerRun: API_BOARD_DEFAULTS.maxDetailsPerRun,
  apiBoardMinIntervalMs: null,
};

export interface DiscoveryDeps {
  repos: DiscoveryRepos;
  settings: { get(): Settings };
  /** Main-process secrets (`SecretsStore.getForUse`); values are never logged or stored. */
  secrets: { getForUse(name: SecretName): Promise<string | null> };
  /**
   * The app's client. M5-2: when it can (`RozgarHttpClient.withAllowedHosts`), the per-company hosts of
   * the run's Recruitee / Workday boards are allowed on a derived client for that run only.
   */
  http: HttpClient & { withAllowedHosts?(hosts: Iterable<string>): HttpClient };
  scoreJobs: ScoreJobs;
  /** Defaults to the DB's applied applications (`repos.applied`). */
  appliedHistory?: AppliedHistory;
  /** The month's Job Bank CSV URL on open.canada.ca; null/absent = Job Bank step skipped. */
  jobBankCsvUrl?: () => string | null | Promise<string | null>;
  log?: Logger;
  now?: () => Date;
  newRunId?: () => string;
  seed?: readonly SeedCompany[];
  limits?: Partial<DiscoveryLimits>;
  /** B2-04: jobs this run closed (their boards stopped listing them); e.g. warn about open applications. */
  onJobsClosed?: (jobIds: readonly number[]) => void;
}

export type RunTrigger = DiscoveryRunSummary['trigger'];

export interface StartResult {
  started: boolean;
  /** The new run, or the run already in progress. */
  runId: string | null;
  /** Resolves when the started run has finished (never rejects); null when nothing was started. */
  done: Promise<DiscoveryRunSummary | null>;
}

export interface DiscoveryService {
  start(trigger: RunTrigger, options?: { signal?: AbortSignal }): StartResult;
  /** Cancels the run in progress; false when none is running. */
  cancel(): boolean;
  isRunning(): boolean;
  /** `discovery.status` without `nextRunAt` (the scheduler adds it). */
  status(): DiscoveryStatus;
  history(limit: number): DiscoveryRunSummary[];
  lastStartedAt(): string | null;
}

type Progress = DiscoveryStatus['progress'];

interface CurrentRun {
  runId: string;
  startedAt: string;
  progress: Progress;
  errors: DiscoveryError[];
  controller: AbortController;
}

/** One successful board poll: its full listing, or null for a 304 (unchanged since the last poll). */
interface BoardListing {
  ats: PolledAtsType;
  slug: string;
  listed: ReadonlySet<string> | null;
}

interface Collected {
  job: Job;
  /** Board jobs: the registry row they were fetched for. */
  companyId: number | null;
}

const MAX_RUN_ERRORS = 200;
const BOARD_FACTORIES: Record<BoardAtsType, typeof createGreenhouseSource> = {
  greenhouse: createGreenhouseSource,
  lever: createLeverSource,
  ashby: createAshbySource,
};
/** M5-2 boards: paged APIs, detail requests for new postings, prepare-only for apply. */
const API_BOARD_FACTORIES: Record<ApiBoardSource, (options: ApiBoardOptions) => ReportingJobSource> = {
  smartrecruiters: createSmartRecruitersSource,
  workable: createWorkableSource,
  recruitee: createRecruiteeSource,
  workday: createWorkdaySource,
};
/** Boards on a host of their own: a 429 there does not pause the whole source. */
const PER_COMPANY_HOST: ReadonlySet<PolledAtsType> = new Set(['recruitee', 'workday']);
const BOARD_SOURCES: readonly PolledAtsType[] = POLLED_ATS_TYPES;
const isLegacyBoardAts = (a: PolledAtsType): a is BoardAtsType => a === 'greenhouse' || a === 'lever' || a === 'ashby';
/** Detail-fetched ids remembered across runs of this process, so a posting dropped after its detail is not fetched again. */
const MAX_REMEMBERED_DETAIL_IDS = 50_000;

/** Saved filters minus the paging / score / review-state keys that only make sense for `jobs.list`. */
function discoveryFilter(filters: JobFilter): JobFilter {
  const { limit: _l, offset: _o, minScore: _m, reviewStates: _r, ...rest } = filters;
  return rest;
}

function nextUtcMidnight(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

/** Local midnight of `now` (the user's day, for the daily soft cap). */
function localDayStart(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

const emptyProgress = (): Progress => ({ sourcesDone: 0, sourcesTotal: 0, jobsFound: 0, jobsNew: 0 });

export function createDiscoveryService(deps: DiscoveryDeps): DiscoveryService {
  const limits: DiscoveryLimits = { ...DEFAULT_DISCOVERY_LIMITS, ...deps.limits };
  const now = deps.now ?? (() => new Date());
  const newRunId = deps.newRunId ?? (() => randomUUID());
  const log = deps.log;
  const { repos } = deps;
  const applied = deps.appliedHistory ?? repos.applied;
  let current: CurrentRun | null = null;
  let last: { summary: DiscoveryRunSummary; progress: Progress } | null = null;
  let seeded = false;
  /** M5-2: `${ats}:${slug}` -> ids whose detail was fetched by this process (stored or dropped). */
  const detailSeen = new Map<string, Set<string>>();
  let detailSeenCount = 0;
  /** Job id -> times the scorer failed on it alone (others in the same call were scored). */
  const scoreFailures = new Map<number, number>();

  // Single-instance app: a `running` row at startup belongs to a run that died with the last process.
  repos.runs.recoverExpired('9999-12-31T23:59:59.999Z');

  function start(trigger: RunTrigger, options: { signal?: AbortSignal } = {}): StartResult {
    if (current) return { started: false, runId: current.runId, done: Promise.resolve(null) };
    const startedAt = now();
    const runId = newRunId();
    const acquired = repos.runs.tryAcquire({
      id: runId,
      trigger,
      startedAt: startedAt.toISOString(),
      leaseExpiresAt: new Date(startedAt.getTime() + limits.leaseMs).toISOString(),
    });
    if (!acquired.acquired) return { started: false, runId: acquired.runningId || null, done: Promise.resolve(null) };
    const controller = new AbortController();
    if (options.signal) {
      if (options.signal.aborted) controller.abort();
      else options.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }
    const run: CurrentRun = { runId, startedAt: startedAt.toISOString(), progress: emptyProgress(), errors: [], controller };
    current = run;
    const done = execute(run, trigger).finally(() => {
      if (current === run) current = null;
    });
    return { started: true, runId, done };
  }

  async function execute(run: CurrentRun, trigger: RunTrigger): Promise<DiscoveryRunSummary> {
    const signal = run.controller.signal;
    const perSource = new Map<DiscoverySourceId, DiscoverySourceRun>();
    const pendingValidators: Array<{ companyId: number; validators: Validators | null }> = [];
    const collected: Collected[] = [];
    const listings: BoardListing[] = [];
    let jobsNew = 0;
    let failed = false;

    const addErrors = (errs: readonly DiscoveryError[]) => {
      for (const e of errs) if (run.errors.length < MAX_RUN_ERRORS) run.errors.push(e);
    };
    const renew = () => {
      if (!repos.runs.renewLease(run.runId, new Date(now().getTime() + limits.leaseMs).toISOString())) {
        log?.warn('discovery run lost its lock; stopping', { runId: run.runId });
        run.controller.abort();
      }
    };
    const timer = setInterval(renew, limits.leaseRenewMs);
    timer.unref?.();

    try {
      const settings = deps.settings.get().discovery;
      const enabled = (id: DiscoverySourceId) => settings.sources[id]?.enabled === true;
      run.progress.sourcesTotal = DISCOVERY_SOURCE_IDS.filter(enabled).length;
      const ctx: SourceContext = { http: deps.http, signal, now };
      const stepDone = () => {
        run.progress.sourcesDone++;
        renew();
      };

      // Registry growth budget of this run (B2-B11), shared by the backlog, Job Bank and aggregators.
      const growth = createGrowthBudget(limits.maxNewBoardsPerRun);
      const growthOptions = () => ({ budget: growth, backlog: repos.backlog, now: now() });

      if (!seeded) {
        try {
          seedRegistry(repos.companies, deps.seed ?? SEED_COMPANIES);
          seeded = true;
        } catch (err) {
          log?.error('seeding the company registry failed', { error: err });
          addErrors([{ component: 'companies', message: 'The bundled company list could not be loaded.' }]);
        }
      }

      try {
        const drained = drainBacklog(repos.companies, repos.backlog, { budget: growth, now: now() });
        if (drained.created + drained.restored > 0) log?.info('registry backlog drained', { added: drained.created, restored: drained.restored });
      } catch (err) {
        log?.warn('draining the registry backlog failed', { error: err });
      }

      /** Pause bookkeeping after a fetch: Retry-After, quota windows. */
      const backOff = (source: DiscoverySourceId, errors: readonly SourceError[], quotaRemaining: number | null) => {
        const t = now();
        const limited = errors.find((e) => e.kind === 'rate_limited' || e.kind === 'quota_exhausted');
        const retryMs = (limited?.retryAfterSeconds ?? limits.defaultPauseSeconds) * 1000;
        if (quotaRemaining === 0 || limited?.kind === 'quota_exhausted') {
          const until = Math.max(nextUtcMidnight(t).getTime(), limited?.retryAfterSeconds != null ? t.getTime() + retryMs : 0);
          repos.quota.pause(source, new Date(until).toISOString(), t);
        } else if (limited) {
          repos.quota.pause(source, new Date(t.getTime() + retryMs).toISOString(), t);
        }
      };

      /** True (and recorded) when the source is paused right now. */
      const paused = (source: DiscoverySourceId): boolean => {
        const q = repos.quota.get(source, now());
        if (q.pausedUntil === null || q.pausedUntil <= now().toISOString()) return false;
        perSource.set(source, { source, fetched: 0, new: 0, errors: 0, quotaRemaining: q.quotaRemaining });
        addErrors([{ component: source, message: `Paused until ${q.pausedUntil} (rate limit or quota).` }]);
        return true;
      };

      const sourceStep = async (source: DiscoverySourceId, fn: () => Promise<void>) => {
        if (!enabled(source)) return;
        if (signal.aborted) return;
        try {
          if (!paused(source)) await fn();
        } catch (err) {
          // Defensive: adapters never throw, but bookkeeping might. Isolate the source.
          log?.error('discovery source step failed', { source, error: err });
          const entry = perSource.get(source) ?? { source, fetched: 0, new: 0, errors: 0, quotaRemaining: null };
          perSource.set(source, { ...entry, errors: entry.errors + 1 });
          addErrors([{ component: source, message: 'This source failed unexpectedly; the other sources were not affected.' }]);
        } finally {
          stepDone();
        }
      };

      // 1. Job Bank: employer discovery + board probing (adds boards polled later in this run).
      await sourceStep('jobbank', async () => {
        const entry: DiscoverySourceRun = { source: 'jobbank', fetched: 0, new: 0, errors: 0, quotaRemaining: null };
        perSource.set('jobbank', entry);
        const q = repos.quota.get('jobbank', now());
        const fresh = q.lastFetchedAt !== null && now().getTime() - Date.parse(q.lastFetchedAt) < limits.jobBankRefreshDays * 86_400_000;
        const csvUrl = fresh ? null : ((await deps.jobBankCsvUrl?.()) ?? null);
        if (csvUrl !== null) {
          const report = await createJobBankCompanySource({ csvUrl, maxCompanies: limits.jobBankMaxEmployers }).fetchWithReport(ctx);
          entry.fetched = report.companies.length;
          entry.errors += report.errors.length;
          addErrors(toDiscoveryErrors(report.errors));
          if (report.errors.length === 0 && !report.cancelled) repos.quota.markFetched('jobbank', now());
          entry.new += importJobBankEmployers(repos.companies, report.companies, limits.jobBankMaxEmployers, growthOptions()).boards;
        }
        if (signal.aborted) return;
        const probe = await probeJobBankEmployers(repos, ctx, { maxProbesPerRun: limits.maxProbesPerRun, probeTtlDays: limits.probeTtlDays, budget: growth, backlog: repos.backlog });
        entry.new += probe.found;
        entry.errors += probe.errors.length;
        addErrors(toDiscoveryErrors(probe.errors));
        if (probe.rateLimited) backOff('jobbank', probe.errors, null);
      });

      // 2. Aggregators: saved searches; quota-bounded; their board links grow the registry.
      const aggregator = async (source: 'adzuna' | 'jooble') => {
        const adzuna = source === 'adzuna' ? adzunaSearches(settings.searches, now()) : [];
        const jooble = source === 'jooble' ? joobleSearches(settings.searches, now()) : [];
        if (adzuna.length + jooble.length === 0) return;
        const q = repos.quota.get(source, now());
        const entry: DiscoverySourceRun = { source, fetched: 0, new: 0, errors: 0, quotaRemaining: q.quotaRemaining };
        perSource.set(source, entry);
        const daily = source === 'adzuna' ? limits.adzunaDailyRequests : limits.joobleDailyRequests;
        const perRun = source === 'adzuna' ? limits.adzunaRunRequests : limits.joobleRunRequests;
        const budget = Math.min(perRun, daily - q.requestsUsed, q.quotaRemaining ?? Number.POSITIVE_INFINITY);
        if (budget <= 0) {
          addErrors([{ component: source, message: 'Request budget for today is used up; searching again tomorrow.' }]);
          return;
        }
        let src: ReportingJobSource;
        if (source === 'adzuna') {
          const [appId, appKey] = [await deps.secrets.getForUse('adzuna_app_id'), await deps.secrets.getForUse('adzuna_app_key')];
          if (!appId || !appKey) {
            entry.errors++;
            addErrors([{ component: source, message: 'Adzuna app id / key are not set (Settings, API keys).' }]);
            return;
          }
          src = createAdzunaSource({ appId, appKey, searches: adzuna, maxRequests: budget, maxPagesPerSearch: limits.aggregatorPagesPerSearch });
        } else {
          const apiKey = await deps.secrets.getForUse('jooble_api_key');
          if (!apiKey) {
            entry.errors++;
            addErrors([{ component: source, message: 'Jooble API key is not set (Settings, API keys).' }]);
            return;
          }
          src = createJoobleSource({ apiKey, searches: jooble, maxRequests: budget, maxPagesPerSearch: limits.aggregatorPagesPerSearch });
        }
        const report = await src.fetchWithReport(ctx);
        const state = repos.quota.record(source, now(), { requests: report.requests, quotaRemaining: report.quotaRemaining });
        backOff(source, report.errors, report.quotaRemaining);
        const jobs = normalizeAll(src, report);
        growFromJobs(repos.companies, jobs, source, growthOptions());
        for (const job of jobs) collected.push({ job, companyId: null });
        Object.assign(entry, { fetched: report.jobs.length, errors: entry.errors + report.errors.length, quotaRemaining: report.quotaRemaining ?? state.quotaRemaining });
        addErrors(toDiscoveryErrors(report.errors));
        run.progress.jobsFound += report.jobs.length;
      };
      await sourceStep('adzuna', () => aggregator('adzuna'));
      await sourceStep('jooble', () => aggregator('jooble'));

      const filter = discoveryFilter(settings.filters);
      /**
       * M5-2 cheap pre-filter on list data, before a detail request: the saved filters on a job built
       * without its description. When the list names no usable place (`2 Locations`), the location
       * filters are left to the full posting.
       */
      const prefilter = (job: Job): boolean => {
        const located = job.province !== null || job.remote === 'remote_ca';
        const { provinces: _p, cities: _c, remote: _r, ...rest } = filter;
        return applyFilter([job], located ? filter : rest, { now: now() }).length > 0;
      };
      const detailBudget: DetailBudget = { remaining: Math.max(0, limits.maxDetailsPerRun) };

      /** The M5-2 adapter of one ATS, with this run's known ids, per-company hosts and budgets. */
      const apiBoardSource = (ats: ApiBoardSource, boards: ReturnType<typeof repos.companies.listActiveBoards>): { src: ReportingJobSource; ctx: SourceContext } => {
        const slugs = boards.map((b) => b.slug);
        const stored = repos.jobs.externalIdsByBoard(ats, slugs);
        const knownIds: Record<string, Set<string>> = {};
        for (const slug of slugs) {
          const ids = new Set([...(stored.get(slug) ?? []), ...(detailSeen.get(`${ats}:${slug}`) ?? [])]);
          if (ids.size > 0) knownIds[slug] = ids;
        }
        let http: HttpClient = deps.http;
        if (PER_COMPANY_HOST.has(ats) && typeof deps.http.withAllowedHosts === 'function') {
          // Hosts only from `boardApiHost` (strict patterns), for this run's client only. Never a wildcard.
          const hosts = [...new Set(boards.flatMap((b) => boardApiHost(ats, b.slug) ?? []))];
          try {
            http = deps.http.withAllowedHosts(hosts);
          } catch (err) {
            log?.warn('board hosts could not be allowed', { source: ats, error: err });
          }
        }
        const src = API_BOARD_FACTORIES[ats]({
          boards: boards.map((b) => ({ slug: b.slug, ref: b.ref, companyName: b.name })),
          knownIds,
          prefilter,
          concurrency: limits.boardConcurrency,
          maxPostingsPerBoard: limits.apiBoardMaxPostings,
          maxDetailsPerBoard: limits.maxDetailsPerBoard,
          detailBudget,
          ...(limits.apiBoardMinIntervalMs === null ? {} : { minIntervalMs: limits.apiBoardMinIntervalMs }),
        });
        return { src, ctx: { ...ctx, http } };
      };

      const rememberDetails = (ats: PolledAtsType, report: SourceFetchReport) => {
        for (const raw of report.jobs) {
          if (raw.boardSlug === null) continue;
          const payload = raw.payload as { detail?: unknown } | null;
          if (payload?.detail === undefined) continue;
          if (detailSeenCount >= MAX_REMEMBERED_DETAIL_IDS) {
            detailSeen.clear();
            detailSeenCount = 0;
          }
          const key = `${ats}:${raw.boardSlug}`;
          const set = detailSeen.get(key) ?? new Set<string>();
          if (!set.has(raw.externalId)) detailSeenCount++;
          set.add(raw.externalId);
          detailSeen.set(key, set);
        }
      };

      // 3. Boards: every active registry board, conditional requests, the board hosts in parallel.
      const board = async (ats: PolledAtsType) => {
        const boards = repos.companies.listActiveBoards(ats);
        const entry: DiscoverySourceRun = { source: ats, fetched: 0, new: 0, errors: 0, quotaRemaining: null };
        perSource.set(ats, entry);
        if (boards.length === 0) return;
        const bySlug = new Map(boards.map((b) => [b.slug, b]));
        let src: ReportingJobSource;
        let report: SourceFetchReport;
        if (isLegacyBoardAts(ats)) {
          const stored = repos.validators.getMany(boards.map((b) => b.id));
          const validators: Record<string, Validators> = {};
          for (const b of boards) {
            const v = stored.get(b.id);
            if (v) validators[b.slug] = v;
          }
          src = BOARD_FACTORIES[ats]({
            slugs: boards.map((b) => ({ slug: b.slug, companyName: b.name })),
            validators,
            concurrency: limits.boardConcurrency,
            maxPostingsPerBoard: limits.maxPostingsPerBoard,
          });
          report = await src.fetchWithReport(ctx);
        } else {
          const api = apiBoardSource(ats, boards);
          src = api.src;
          report = await src.fetchWithReport(api.ctx);
          rememberDetails(ats, report);
        }
        const at = now().toISOString();
        const notFound = new Set(report.errors.filter((e) => e.kind === 'not_found').map((e) => e.target));
        const polled: number[] = [];
        const gone: number[] = [];
        const rawIds = new Map<string, Set<string>>();
        for (const raw of report.jobs) {
          if (raw.boardSlug === null) continue;
          const ids = rawIds.get(raw.boardSlug) ?? new Set<string>();
          ids.add(raw.externalId);
          rawIds.set(raw.boardSlug, ids);
        }
        for (const t of report.targets) {
          const b = bySlug.get(t.target);
          if (!b) continue;
          if (t.outcome === 'ok' || t.outcome === 'not_modified') {
            polled.push(b.id);
            pendingValidators.push({ companyId: b.id, validators: t.validators });
            if (t.outcome === 'not_modified') repos.jobs.touchBoard(ats, b.slug, at);
            // B2-04: a complete listing (or an unchanged one) tells which stored postings are gone.
            if (t.outcome === 'not_modified') listings.push({ ats, slug: b.slug, listed: null });
            else if (t.listedIds !== undefined) {
              // M5-2 boards: stored postings are not re-sent as jobs (no detail refetch), so the
              // listing itself says they are still live.
              repos.jobs.touchBoard(ats, b.slug, at);
              if (t.complete === true) listings.push({ ats, slug: b.slug, listed: new Set(t.listedIds) });
            } else if (t.postings < limits.maxPostingsPerBoard) listings.push({ ats, slug: b.slug, listed: rawIds.get(b.slug) ?? new Set() });
          } else if (t.outcome === 'failed' && notFound.has(t.target)) {
            gone.push(b.id);
          }
        }
        repos.companies.markPolled(polled, at);
        repos.companies.archive(gone, at);
        // A 429 from one company's own host (Recruitee, Workday) stops only that host this run; the
        // source is paused only when its shared API host limits us.
        backOff(ats, PER_COMPANY_HOST.has(ats) ? report.errors.filter((e) => e.kind !== 'rate_limited') : report.errors, null);
        // Postings fall back to the registry name, so a different name came from the board API itself
        // (Greenhouse `company_name`): it replaces the registry name (B2-B11).
        const apiNames = new Map<number, string>();
        for (const job of normalizeAll(src, report)) {
          const companyId = job.boardSlug === null ? null : (bySlug.get(job.boardSlug)?.id ?? null);
          if (companyId !== null && !apiNames.has(companyId)) apiNames.set(companyId, job.companyName);
          collected.push({ job, companyId });
        }
        renameFromBoardApi(repos.companies, boards, apiNames);
        Object.assign(entry, { fetched: report.jobs.length, errors: report.errors.length });
        addErrors(toDiscoveryErrors(report.errors));
        run.progress.jobsFound += report.jobs.length;
      };
      await Promise.all(BOARD_SOURCES.map((ats) => sourceStep(ats, () => board(ats))));

      // 4. Normalize -> dedupe -> filter -> upsert.
      const appliedIndex = await loadAppliedIndex(settings.companyCooldownDays, run);
      // An aggregator posting on a known board carries the registry's name, not the aggregator's
      // label (B2-B11), so it also dedupes against the board's own copy of the posting.
      const named = collected.map((c) => (c.companyId === null ? { ...c, job: withRegistryName(c.job) } : c));
      const companyOf = new Map<Job, number | null>(named.map((c) => [c.job, c.companyId]));
      const { unique } = dedupeJobs(named.map((c) => c.job));
      const kept = applyFilter(unique, filter, { now: now() }).filter((j) => appliedIndex.reason(j) === null);
      // Postings of companies the user removed from the watchlist are not stored (nor scored).
      const removed = repos.companies.removedIds();
      const items = kept.flatMap((job) => {
        const companyId = companyOf.get(job) ?? resolveCompany(job);
        return companyId === null || removed.has(companyId) ? [] : [{ job, companyId }];
      });
      const result = repos.jobs.upsertMany(items, now().toISOString());
      jobsNew = result.inserted.length;
      for (const ins of result.inserted) {
        const e = perSource.get(ins.source);
        if (e) e.new++;
      }
      run.progress.jobsNew = jobsNew;
      repos.runs.progress(run.runId, { jobsFound: run.progress.jobsFound, jobsNew });
      // Only now are the postings behind these validators safely stored.
      repos.validators.setMany(pendingValidators, now().toISOString());
      if (!signal.aborted) markClosed(listings);
      log?.info('discovery stored jobs', { fetched: collected.length, unique: unique.length, kept: kept.length, inserted: jobsNew, updated: result.updated, duplicatesOfStored: result.duplicatesOfStored });

      // 5. Score and fill the review queue (skipped when cancelled: no LLM spend after "stop").
      if (!signal.aborted) await fillQueue(settings, filter, appliedIndex, run);
    } catch (err) {
      failed = true;
      log?.error('discovery run failed', { runId: run.runId, error: err });
      addErrors([{ component: 'discovery', message: 'Discovery stopped because of an internal error.' }]);
    } finally {
      clearInterval(timer);
    }

    const cancelled = signal.aborted;
    if (cancelled) addErrors([{ component: 'discovery', message: 'The run was cancelled.' }]);
    const finishedAt = now().toISOString();
    const summary: DiscoveryRunSummary = {
      runId: run.runId,
      trigger,
      state: failed || cancelled ? 'failed' : 'succeeded',
      startedAt: run.startedAt,
      finishedAt,
      jobsFound: run.progress.jobsFound,
      jobsNew,
      perSource: DISCOVERY_SOURCE_IDS.flatMap((id) => {
        const e = perSource.get(id);
        return e ? [e] : [];
      }),
      errors: run.errors.slice(0, MAX_RUN_ERRORS),
    };
    try {
      repos.runs.finish(run.runId, {
        state: summary.state as 'succeeded' | 'failed',
        finishedAt,
        jobsFound: summary.jobsFound,
        jobsNew,
        perSource: summary.perSource,
        errors: summary.errors,
      });
    } catch (err) {
      log?.error('recording the discovery run failed', { runId: run.runId, error: err });
    }
    last = { summary, progress: { ...run.progress } };
    log?.info('discovery run finished', { runId: run.runId, state: summary.state, jobsFound: summary.jobsFound, jobsNew, errors: summary.errors.length });
    return summary;
  }

  /** B2-04: misses per board listing; postings gone for `closeAfterMissedPolls` polls are closed. */
  function markClosed(listings: readonly BoardListing[]): void {
    const closed: number[] = [];
    let reopened = 0;
    for (const l of listings) {
      try {
        const r = repos.jobs.recordBoardListing(l.ats, l.slug, l.listed, limits.closeAfterMissedPolls);
        closed.push(...r.closed);
        reopened += r.reopened.length;
      } catch (err) {
        log?.warn('closed-posting bookkeeping failed', { source: l.ats, error: err });
      }
    }
    if (closed.length + reopened > 0) log?.info('postings closed by their boards', { closed: closed.length, reopened });
    if (closed.length > 0 && deps.onJobsClosed) {
      try {
        deps.onJobsClosed(closed);
      } catch (err) {
        log?.warn('closed-posting notice failed', { error: err });
      }
    }
  }

  function normalizeAll(src: ReportingJobSource, report: SourceFetchReport): Job[] {
    const jobs: Job[] = [];
    for (const raw of report.jobs) {
      const j = src.normalize(raw);
      if (j) jobs.push(j);
    }
    return jobs;
  }

  /** The active registry board an aggregator posting's apply URL names, if any. */
  function knownBoard(job: Job): { id: number; name: string } | null {
    if (job.boardSlug === null || !isPolledAtsType(job.atsType)) return null;
    const existing = repos.companies.findBoard(job.atsType, job.boardSlug);
    return existing !== null && existing.archivedAt === null ? { id: existing.id, name: existing.name } : null;
  }

  function withRegistryName(job: Job): Job {
    const board = knownBoard(job);
    return board !== null && board.name !== job.companyName ? { ...job, companyName: board.name } : job;
  }

  /**
   * Registry row for an aggregator posting: its board when that board is in the registry and active,
   * else the slug-less employer. Boards are never created here: registry growth is bounded
   * (`growFromJobs`, B2-B11), and the board API is authoritative (a board it just answered 404 for
   * stays archived; the posting is filed under the employer so it is not hidden with the board).
   */
  function resolveCompany(job: Job): number | null {
    const via = job.source === 'adzuna' || job.source === 'jooble' ? job.source : 'manual';
    const board = knownBoard(job);
    if (board !== null) return board.id;
    return repos.companies.upsertEmployer({ name: job.companyName, atsType: job.atsType, discoveredVia: via })?.id ?? null;
  }

  async function loadAppliedIndex(cooldownDays: number, run: CurrentRun): Promise<AppliedIndex> {
    try {
      return buildAppliedIndex(await applied.list(), { cooldownDays, now: now() });
    } catch (err) {
      // Better to show a job twice than to stop discovery; the apply step re-checks one-per-job.
      log?.warn('applied history unavailable', { error: err });
      if (run.errors.length < MAX_RUN_ERRORS) run.errors.push({ component: 'tracker', message: 'Past applications could not be read; already-applied jobs may show up again.' });
      return buildAppliedIndex([], { cooldownDays: 0, now: now() });
    }
  }

  async function fillQueue(settings: Settings['discovery'], filter: JobFilter, appliedIndex: AppliedIndex, run: CurrentRun): Promise<void> {
    const t = now();
    const since = new Date(t.getTime() - limits.queueLookbackDays * 86_400_000).toISOString();
    const candidates = repos.jobs.queueCandidates(since, limits.maxQueueCandidates);
    // Re-check the backlog against today's filters and applications.
    const allowed = new Set(applyFilter(candidates.map((c) => c.record), filter, { now: t }).filter((r) => appliedIndex.reason(r) === null).map((r) => r.id));
    const eligible = candidates.filter((c) => allowed.has(c.record.id));
    const scores = new Map<number, number>();
    for (const c of eligible) if (c.match) scores.set(c.record.id, c.match.score);

    // Scoring is the run's only AI (GPU) work, so it happens only when the queue can take jobs today:
    // with the daily cap reached, new jobs wait unscored for a run with free slots. Jobs already
    // scored, skipped, applied to or closed are never sent again (only unscored `new` jobs are).
    const slots = Math.max(0, settings.dailySoftCap - repos.jobs.queuedSince(localDayStart(t).toISOString()));
    if (slots === 0) {
      log?.info('review queue full for today; scoring deferred', { eligible: eligible.length });
      return;
    }
    const unscored = eligible
      .filter((c) => c.match === null && (scoreFailures.get(c.record.id) ?? 0) < limits.maxScoreAttempts)
      .slice(0, limits.maxScorePerRun)
      .map((c) => c.record);
    if (unscored.length > 0) {
      try {
        const asked = new Set(unscored.map((r) => r.id));
        const matches = (await deps.scoreJobs(unscored, { signal: run.controller.signal })).flatMap((m) => {
          const parsed = JobMatchSchema.safeParse(m);
          return parsed.success && asked.has(parsed.data.jobId) ? [parsed.data] : [];
        });
        repos.jobs.upsertMatches(matches, now().toISOString());
        for (const m of matches) {
          scores.set(m.jobId, m.score);
          scoreFailures.delete(m.jobId);
        }
        // Count a failure only when the scorer worked for other jobs (a down model is not the job's fault).
        if (matches.length > 0 && !run.controller.signal.aborted) {
          for (const id of asked) if (!scores.has(id)) scoreFailures.set(id, (scoreFailures.get(id) ?? 0) + 1);
        }
      } catch (err) {
        log?.warn('match scoring failed', { error: err });
        if (run.errors.length < MAX_RUN_ERRORS) run.errors.push({ component: 'scoring', message: 'Match scoring failed; new jobs will be scored on the next run.' });
      }
    }
    if (run.controller.signal.aborted) return;
    const ranked = eligible
      .filter((c) => (scores.get(c.record.id) ?? -1) >= settings.minMatchScore)
      .sort((a, b) => scores.get(b.record.id)! - scores.get(a.record.id)! || b.record.discoveredAt.localeCompare(a.record.discoveredAt) || b.record.id - a.record.id);
    const queued = repos.jobs.enqueue(ranked.slice(0, slots).map((c) => c.record.id), now().toISOString());
    log?.info('review queue filled', { queued, slots, eligible: eligible.length });
  }

  function status(): DiscoveryStatus {
    if (current) {
      return {
        state: 'running',
        runId: current.runId,
        startedAt: current.startedAt,
        finishedAt: null,
        progress: { ...current.progress },
        errors: current.errors.slice(0, MAX_RUN_ERRORS),
        nextRunAt: null,
      };
    }
    const summary = last?.summary ?? repos.runs.latest();
    if (!summary) return { state: 'idle', runId: null, startedAt: null, finishedAt: null, progress: emptyProgress(), errors: [], nextRunAt: null };
    const progress = last?.summary === summary ? last.progress : { sourcesDone: summary.perSource.length, sourcesTotal: summary.perSource.length, jobsFound: summary.jobsFound, jobsNew: summary.jobsNew };
    return {
      state: summary.state === 'failed' ? 'error' : summary.state === 'running' ? 'running' : 'idle',
      runId: summary.runId,
      startedAt: summary.startedAt,
      finishedAt: summary.finishedAt,
      progress,
      errors: summary.errors,
      nextRunAt: null,
    };
  }

  return {
    start,
    cancel() {
      if (!current) return false;
      current.controller.abort();
      return true;
    },
    isRunning: () => current !== null,
    status,
    history: (limit) => repos.runs.history(limit),
    lastStartedAt: () => repos.runs.lastStartedAt(),
  };
}
