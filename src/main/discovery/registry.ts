/**
 * Company registry growth (SYSTEM_DESIGN §2): (1) boards found in aggregator apply URLs, (2) the
 * bundled seed list, (3) Job Bank employers probed for Greenhouse / Lever / Ashby boards.
 *
 * Probing is bounded per run (`maxProbesPerRun` and the run's growth budget), one request at a time, stops on the first 429, and
 * caches every result (negative ones too) for `probeTtlDays`, so each employer costs a handful of
 * requests per quarter at most.
 */
import { z } from 'zod';
import {
  BoardSlugSchema,
  CompanyCandidateSchema,
  isPolledAtsType,
  type CompanyCandidate,
  type CompanyDiscoveryOrigin,
  type Job,
  type SourceContext,
} from '../../shared/contracts';
import { dedupeCompanyKey } from '../pipeline/dedupe';
import { boardsFromJobs, companyNameFromSlug, createAshbySource, createGreenhouseSource, createLeverSource, type SourceError } from '../sources';
import type { BoardAtsType, BoardBacklogRepo, BoardInput, CompanyRepo, ProbeRepo, ProbeResult } from '../repos';
import seedJson from './seed-companies.json';

export interface SeedCompany {
  name: string;
  atsType: BoardAtsType;
  slug: string;
}

const SeedFileSchema = z.object({
  verifiedAt: z.string(),
  companies: z
    .array(z.object({ name: z.string().trim().min(1).max(300), atsType: z.enum(['greenhouse', 'lever', 'ashby']), slug: BoardSlugSchema }))
    .max(10_000),
});

/** The bundled seed list (validated; a broken resource fails loudly in tests, not silently at runtime). */
export const SEED_COMPANIES: readonly SeedCompany[] = SeedFileSchema.parse(seedJson).companies;

/** Adds the seed boards (idempotent; archived boards stay archived). Returns how many were new. */
export function seedRegistry(companies: CompanyRepo, seed: readonly SeedCompany[] = SEED_COMPANIES): number {
  return companies.upsertBoards(
    seed.map((s) => ({ name: s.name, atsType: s.atsType, boardSlug: s.slug, discoveredVia: 'seed' as const })),
  ).created;
}

const isBoardAts = (a: string): a is BoardAtsType => a === 'greenhouse' || a === 'lever' || a === 'ashby';

/**
 * B2-B11: at most this many boards join (or return to) the registry per discovery run.
 *
 * The growth budget (this and {@link MAX_BOARD_BACKLOG}) bounds what *untrusted* sources add on their
 * own: aggregator apply URLs, the seed list, Job Bank probing. The M5 spreadsheet import
 * (`src/main/watchlist/import`) bypasses it on purpose: the user saw every row in the preview and
 * confirmed it, so its boards and pages are inserted directly (`CompanyRepo.insertWatched`, one
 * transaction) and never go through `addBoardsWithinBudget` or the backlog. See
 * {@link IMPORT_BYPASSES_GROWTH_BUDGET} and SYSTEM_DESIGN §2.
 */
export const MAX_NEW_BOARDS_PER_RUN = 100;
/** M5-1: the user-confirmed spreadsheet import is not charged against the per-run growth budget. */
export const IMPORT_BYPASSES_GROWTH_BUDGET = true;
/** B2-B11: a board archived after a 404 is not re-added from aggregator data for this long. */
export const ARCHIVED_BOARD_COOLDOWN_DAYS = 30;
/** Boards waiting for budget in later runs; beyond this, newly seen boards are dropped. */
export const MAX_BOARD_BACKLOG = 5000;

/** The registry-growth allowance of one run, shared by every growth step of that run. */
export interface GrowthBudget {
  remaining: number;
}

export function createGrowthBudget(max = MAX_NEW_BOARDS_PER_RUN): GrowthBudget {
  return { remaining: Math.max(0, Math.floor(max)) };
}

export interface GrowthOptions {
  /** Shared per run; default: a fresh {@link MAX_NEW_BOARDS_PER_RUN} budget for this call. */
  budget?: GrowthBudget;
  /** Where boards over budget wait (FIFO). Without it they are dropped (seen again later). */
  backlog?: BoardBacklogRepo;
  now?: Date;
}

export interface GrowthResult {
  created: number;
  restored: number;
  /** Queued in the backlog for a later run. */
  backlogged: number;
}

const compact = (s: string): string =>
  s
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

/**
 * The registry name for a board first seen in aggregator data (B2-B11). An aggregator's label is
 * untrusted: it is kept only when it spells the board's own slug (`Geotab Inc.` for `geotab`,
 * `PointClickCare` for `pointclickcare`); otherwise the name comes from the slug. The board API's own
 * company name replaces it once the board is polled (`renameFromBoardApi`).
 */
export function registryNameForBoard(label: string, slug: string): string {
  const s = compact(slug);
  if (s !== '' && (compact(label) === s || compact(dedupeCompanyKey(label)) === s)) return label;
  return companyNameFromSlug(slug);
}

/**
 * Adds boards within the run's budget, in order. A board already active costs nothing. A board
 * archived after a 404 is restored only when that was {@link ARCHIVED_BOARD_COOLDOWN_DAYS} or more
 * ago (and then costs one); a recently archived board is ignored, not queued. Over budget, new boards
 * go to the backlog.
 */
export function addBoardsWithinBudget(companies: CompanyRepo, inputs: readonly BoardInput[], options: GrowthOptions = {}): GrowthResult {
  const budget = options.budget ?? createGrowthBudget();
  const now = options.now ?? new Date();
  const cutoff = new Date(now.getTime() - ARCHIVED_BOARD_COOLDOWN_DAYS * 86_400_000).toISOString();
  const result: GrowthResult = { created: 0, restored: 0, backlogged: 0 };
  const overflow: BoardInput[] = [];
  const seen = new Set<string>();
  for (const input of inputs) {
    const parsed = BoardSlugSchema.safeParse(input.boardSlug);
    if (!parsed.success) continue;
    const key = `${input.atsType}:${parsed.data}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const existing = companies.findBoard(input.atsType, parsed.data);
    if (existing !== null) {
      if (existing.archivedAt === null || existing.archivedAt >= cutoff) continue;
      if (budget.remaining <= 0) continue; // seen again in a later run
      const r = companies.upsertBoard(input, { restoreArchived: true, restoreArchivedBefore: cutoff });
      if (r.restored) {
        budget.remaining--;
        result.restored++;
      }
      continue;
    }
    if (budget.remaining <= 0) {
      overflow.push({ ...input, boardSlug: parsed.data });
      continue;
    }
    if (companies.upsertBoard(input).created) {
      budget.remaining--;
      result.created++;
    }
  }
  if (overflow.length > 0 && options.backlog) {
    result.backlogged = options.backlog.add(overflow, now.toISOString(), MAX_BOARD_BACKLOG);
  }
  return result;
}

/** Moves the oldest backlog boards into the registry, within the run's budget (call before growth). */
export function drainBacklog(companies: CompanyRepo, backlog: BoardBacklogRepo, options: { budget: GrowthBudget; now?: Date }): GrowthResult {
  const total: GrowthResult = { created: 0, restored: 0, backlogged: 0 };
  // Entries that turn out to be active or recently archived cost nothing, so keep reading batches.
  for (let guard = 0; guard < 50 && options.budget.remaining > 0; guard++) {
    const batch = backlog.oldest(options.budget.remaining);
    if (batch.length === 0) break;
    const r = addBoardsWithinBudget(companies, batch, { budget: options.budget, ...(options.now ? { now: options.now } : {}) });
    total.created += r.created;
    total.restored += r.restored;
    backlog.remove(batch);
  }
  return total;
}

/**
 * Registry growth from aggregator postings: each polled board (M5: all seven types) named in an apply URL,
 * bounded by the run's budget (B2-B11), named by {@link registryNameForBoard}.
 */
export function growFromJobs(companies: CompanyRepo, jobs: readonly Job[], via: CompanyDiscoveryOrigin, options: GrowthOptions = {}): GrowthResult {
  // M5-1: every polled ATS grows the registry (SmartRecruiters / Workday with their `boardRef`).
  const inputs: BoardInput[] = boardsFromJobs(jobs).flatMap((c) =>
    c.boardSlug !== null && isPolledAtsType(c.atsType)
      ? [{ name: registryNameForBoard(c.name, c.boardSlug), atsType: c.atsType, boardSlug: c.boardSlug, boardRef: c.boardRef ?? null, discoveredVia: via }]
      : [],
  );
  return addBoardsWithinBudget(companies, inputs, options);
}

/**
 * After polling boards: a board whose API names its company (Greenhouse `company_name`) gets that
 * name in the registry. `apiNames`: board id -> the name its postings carried.
 */
export function renameFromBoardApi(companies: CompanyRepo, boards: ReadonlyArray<{ id: number; name: string }>, apiNames: ReadonlyMap<number, string>): number {
  let renamed = 0;
  for (const b of boards) {
    const name = apiNames.get(b.id)?.replace(/\s+/g, ' ').trim();
    if (!name || name === b.name) continue;
    companies.rename(b.id, name);
    renamed++;
  }
  return renamed;
}

/**
 * Stores Job Bank employers: those whose CSV row already links a board become boards (within the
 * run's growth budget), the rest slug-less employers (later probed). Untrusted candidates are
 * validated first.
 */
export function importJobBankEmployers(
  companies: CompanyRepo,
  candidates: readonly CompanyCandidate[],
  maxEmployers: number,
  options: GrowthOptions = {},
): { boards: number; employers: number } {
  const boards: BoardInput[] = [];
  const employers: Array<{ name: string; discoveredVia: 'jobbank' }> = [];
  for (const raw of candidates) {
    const parsed = CompanyCandidateSchema.safeParse(raw);
    if (!parsed.success) continue;
    const c = parsed.data;
    if (c.boardSlug !== null && isBoardAts(c.atsType)) boards.push({ name: c.name, atsType: c.atsType, boardSlug: c.boardSlug, discoveredVia: 'jobbank' });
    else if (employers.length < maxEmployers) employers.push({ name: c.name, discoveredVia: 'jobbank' });
  }
  return { boards: addBoardsWithinBudget(companies, boards, options).created, employers: companies.upsertEmployers(employers) };
}

/**
 * Board slugs to try for an employer name, most likely first: `Acme Software Inc.` -> `acmesoftware`,
 * `acme-software`. At most `max`; names that yield no valid slug give none.
 */
export function slugGuesses(name: string, max = 2): string[] {
  const words = dedupeCompanyKey(name)
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .split(' ')
    .map((w) => w.replace(/[^a-z0-9]/g, ''))
    .filter((w) => w !== '');
  if (words.length === 0) return [];
  const out: string[] = [];
  // The first word alone (`acme` for `Acme Software`) is not tried: it hits unrelated boards too often.
  for (const g of [words.join(''), words.join('-')]) {
    // Very short guesses (`ab`, `ca`) would hit unrelated boards.
    if (g.length < 3 || out.includes(g) || !BoardSlugSchema.safeParse(g).success) continue;
    out.push(g);
    if (out.length >= max) break;
  }
  return out;
}

export interface ProbeOptions {
  maxProbesPerRun: number;
  /** Re-probe an employer after this many days (negative results included). */
  probeTtlDays: number;
  /** Slug guesses per employer (each tried on all three boards). */
  guessesPerEmployer?: number;
  /**
   * The run's registry-growth budget (B2-R07): probe finds count against it like every other growth
   * path. Once it is used up no further employer is probed this run (they stay due for the next).
   * Default: a fresh {@link MAX_NEW_BOARDS_PER_RUN} budget for this call.
   */
  budget?: GrowthBudget;
  /** Where a find over budget waits (FIFO); see {@link GrowthOptions.backlog}. */
  backlog?: BoardBacklogRepo;
}

export interface ProbeOutcome {
  probed: number;
  found: number;
  requests: number;
  /** Failures other than the expected 404s (rate limit, network, ...). */
  errors: SourceError[];
  rateLimited: boolean;
  retryAfterSeconds: number | null;
}

const PROBE_ORDER: readonly BoardAtsType[] = ['greenhouse', 'lever', 'ashby'];

function adapterFor(ats: BoardAtsType, slug: string, name: string) {
  const options = { slugs: [{ slug, companyName: name }], concurrency: 1, maxPostingsPerBoard: 1, timeoutMs: 20_000 };
  if (ats === 'greenhouse') return createGreenhouseSource(options);
  if (ats === 'lever') return createLeverSource(options);
  return createAshbySource(options);
}

/**
 * Probes stored Job Bank employers that have no board yet. A board counts as found only when it lists
 * at least one posting (an empty "board" is useless, and it lowers false positives from guessed
 * slugs). Found boards join the registry with `discoveredVia: 'jobbank'`.
 */
export async function probeJobBankEmployers(
  deps: { companies: CompanyRepo; probes: ProbeRepo },
  ctx: SourceContext,
  options: ProbeOptions,
): Promise<ProbeOutcome> {
  const outcome: ProbeOutcome = { probed: 0, found: 0, requests: 0, errors: [], rateLimited: false, retryAfterSeconds: null };
  const max = Math.max(0, Math.floor(options.maxProbesPerRun));
  if (max === 0) return outcome;
  const now = ctx.now();
  const since = new Date(now.getTime() - options.probeTtlDays * 86_400_000).toISOString();
  const withBoards = deps.companies.nameKeysWithBoards();
  const employers = deps.companies.listEmployers('jobbank').filter((e) => !withBoards.has(e.nameKey));
  const fresh = deps.probes.probedSince(employers.map((e) => e.nameKey), since);
  const todo = employers.filter((e) => !fresh.has(e.nameKey)).slice(0, max);
  const budget = options.budget ?? createGrowthBudget();

  for (const employer of todo) {
    if (ctx.signal.aborted || outcome.rateLimited || budget.remaining <= 0) break;
    const result: ProbeResult = { nameKey: employer.nameKey, found: false, atsType: null, boardSlug: null };
    let complete = true;
    search: for (const slug of slugGuesses(employer.name, options.guessesPerEmployer ?? 2)) {
      for (const ats of PROBE_ORDER) {
        if (ctx.signal.aborted) {
          complete = false;
          break search;
        }
        const report = await adapterFor(ats, slug, employer.name).fetchWithReport(ctx);
        outcome.requests += report.requests;
        const target = report.targets[0];
        if (target?.outcome === 'ok' && target.postings > 0) {
          Object.assign(result, { found: true, atsType: ats, boardSlug: slug });
          break search;
        }
        for (const e of report.errors) {
          if (e.kind === 'not_found') continue;
          if (e.kind === 'cancelled') continue;
          outcome.errors.push({ ...e, source: 'jobbank', target: `probe ${ats}/${slug}` });
          if (e.kind === 'rate_limited') {
            outcome.rateLimited = true;
            outcome.retryAfterSeconds = e.retryAfterSeconds;
          }
          // Transient failure: do not cache a negative result for this employer.
          complete = false;
        }
        if (outcome.rateLimited || report.cancelled) {
          complete = false;
          break search;
        }
      }
    }
    if (!complete && !result.found) continue;
    outcome.probed++;
    deps.probes.record([result], now.toISOString());
    if (result.found && result.atsType && result.boardSlug && isBoardAts(result.atsType)) {
      const r = addBoardsWithinBudget(
        deps.companies,
        [{ name: employer.name, atsType: result.atsType, boardSlug: result.boardSlug, discoveredVia: 'jobbank' }],
        { budget, ...(options.backlog ? { backlog: options.backlog } : {}), now },
      );
      outcome.found += r.created + r.restored;
    }
  }
  return outcome;
}
