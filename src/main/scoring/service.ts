/**
 * Match scoring service (SYSTEM_DESIGN §2 "Match scoring"). `scoreJobs` is the function M2-1
 * discovery injects.
 *
 * - One `score` call per job (job text in `untrusted[0]`, nothing else): a hostile posting can only
 *   affect its own extraction. Calls run with bounded concurrency and stop on abort.
 * - The extraction is cached in `job_skills` keyed by job id + hash of the posting text, so a
 *   re-score after a content-pool change makes no AI call; finished matches are memoized per
 *   (job, posting hash, pool hash).
 * - Jobs whose call fails are left out (discovery retries them next run); if every call failed the
 *   first error is thrown so the run reports a scoring error.
 */
import { eq } from 'drizzle-orm';
import type { ContentItem } from '../../shared/contracts/content';
import type { JobMatch, JobRecord } from '../../shared/contracts/job';
import type { RozgarOrm } from '../db/client';
import { jobSkills } from '../db/schema';
import type { LlmGateway } from '../llm/gateway';
import type { Logger } from '../log/logger';
import { jobHash } from './job-text';
import { computeMatch, poolEvidence, type PoolEvidence } from './match';
import { buildScoreRequest, ScoreExtractionSchema, type ScoreExtraction } from './prompt';

export interface CachedExtraction extends ScoreExtraction {
  jobHash: string;
  model: string;
}

export interface SkillCacheRepo {
  get(jobId: number): CachedExtraction | null;
  put(jobId: number, value: CachedExtraction): void;
}

export function createSkillCacheRepo(orm: RozgarOrm): SkillCacheRepo {
  return {
    get(jobId) {
      const r = orm.select().from(jobSkills).where(eq(jobSkills.jobId, jobId)).get();
      if (!r) return null;
      const parsed = ScoreExtractionSchema.safeParse({ requiredSkills: r.required, niceToHaveSkills: r.niceToHave });
      return parsed.success ? { ...parsed.data, jobHash: r.jobHash, model: r.model } : null;
    },
    put(jobId, v) {
      const row = { jobHash: v.jobHash, required: v.requiredSkills, niceToHave: v.niceToHaveSkills, model: v.model.slice(0, 100) };
      orm
        .insert(jobSkills)
        .values({ jobId, ...row })
        .onConflictDoUpdate({ target: jobSkills.jobId, set: row })
        .run();
    },
  };
}

/** In-memory cache for tests and previews. */
export function createMemorySkillCache(): SkillCacheRepo & { size(): number } {
  const m = new Map<number, CachedExtraction>();
  return { get: (id) => m.get(id) ?? null, put: (id, v) => void m.set(id, v), size: () => m.size };
}

export interface ScoringDeps {
  gateway: Pick<LlmGateway, 'complete'>;
  content: { list(): readonly ContentItem[] | Promise<readonly ContentItem[]> };
  cache: SkillCacheRepo;
  log?: Logger;
  /**
   * Parallel `score` calls (default 4), read at each `scoreJobs` call. Main passes 1 when a local
   * model scores: parallel requests to one GPU only raise its load and memory, not the throughput.
   */
  concurrency?: number | (() => number);
}

export type ScoringJob = Pick<JobRecord, 'id' | 'title' | 'companyName' | 'location' | 'description'>;

export interface ScoredJob {
  match: JobMatch;
  /** The extracted skills (used as extra skill terms by the grounding verifier). */
  extraction: ScoreExtraction;
}

export interface ScoringService {
  /** M2-1 `ScoreJobs`. */
  scoreJobs(jobs: readonly ScoringJob[], options?: { signal?: AbortSignal }): Promise<JobMatch[]>;
  /** One job (throws on failure). */
  scoreJob(job: ScoringJob, options?: { signal?: AbortSignal }): Promise<ScoredJob>;
  /** Forget memoized matches (call after the content pool changed). */
  invalidate(): void;
}

const MAX_MEMO = 5_000;

export function createScoringService(deps: ScoringDeps): ScoringService {
  const log = deps.log?.child('scoring');
  const memo = new Map<string, ScoredJob>();
  let evidence: { pool: readonly ContentItem[]; ev: PoolEvidence } | null = null;

  async function getEvidence(): Promise<PoolEvidence> {
    const pool = await deps.content.list();
    if (evidence?.pool !== pool) evidence = { pool, ev: poolEvidence(pool) };
    return evidence.ev;
  }

  async function extraction(job: ScoringJob, hash: string, signal?: AbortSignal): Promise<CachedExtraction> {
    const cached = deps.cache.get(job.id);
    if (cached && cached.jobHash === hash) return cached;
    const res = await deps.gateway.complete(buildScoreRequest(job, signal));
    const value: CachedExtraction = { ...res.data, jobHash: hash, model: res.model };
    try {
      deps.cache.put(job.id, value);
    } catch (err) {
      log?.warn('skill cache write failed', { error: err instanceof Error ? err.name : 'unknown' });
    }
    return value;
  }

  async function scoreJob(job: ScoringJob, options: { signal?: AbortSignal } = {}): Promise<ScoredJob> {
    const ev = await getEvidence();
    const hash = jobHash(job);
    const key = `${job.id}\u0000${hash}\u0000${ev.hash}`;
    const hit = memo.get(key);
    if (hit) return hit;
    const ex = await extraction(job, hash, options.signal);
    const m = computeMatch(ex, ev);
    const out: ScoredJob = {
      match: { jobId: job.id, score: m.score, matchedSkills: m.matchedSkills, missingSkills: m.missingSkills, model: ex.model.slice(0, 100) },
      extraction: { requiredSkills: ex.requiredSkills, niceToHaveSkills: ex.niceToHaveSkills },
    };
    if (memo.size >= MAX_MEMO) memo.clear();
    memo.set(key, out);
    return out;
  }

  return {
    scoreJob,
    invalidate: () => {
      memo.clear();
      evidence = null;
    },
    async scoreJobs(jobs, options = {}) {
      const results: JobMatch[] = [];
      const errors: Error[] = [];
      let failed = 0;
      let next = 0;
      const worker = async () => {
        while (next < jobs.length && !options.signal?.aborted) {
          const job = jobs[next++]!;
          try {
            results.push((await scoreJob(job, options)).match);
          } catch (err) {
            failed++;
            errors.push(err instanceof Error ? err : new Error('scoring failed'));
          }
        }
      };
      const limit = typeof deps.concurrency === 'function' ? deps.concurrency() : (deps.concurrency ?? 4);
      const n = Math.max(1, Math.min(limit, jobs.length));
      await Promise.all(Array.from({ length: n }, worker));
      if (failed > 0) log?.warn('some jobs could not be scored', { failed, scored: results.length });
      if (results.length === 0 && errors[0]) throw errors[0];
      return results.sort((a, b) => a.jobId - b.jobId);
    },
  };
}
