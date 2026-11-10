import { z } from 'zod';
import {
  HttpsUrlSchema,
  IdSchema,
  IsoDateTimeSchema,
  LongTextSchema,
  ProvinceSchema,
  ShortTextSchema,
} from './common';
import { AtsTypeSchema, BoardSlugSchema } from './company';

export const SOURCE_IDS = ['greenhouse', 'lever', 'ashby', 'adzuna', 'jooble', 'jobbank'] as const;
export const SourceIdSchema = z.enum(SOURCE_IDS);
export type SourceId = z.infer<typeof SourceIdSchema>;

export const ROLE_FAMILIES = ['tech', 'sales', 'admin', 'business_other'] as const;
export const RoleFamilySchema = z.enum(ROLE_FAMILIES);
export type RoleFamily = z.infer<typeof RoleFamilySchema>;

export const LEVELS = ['intern', 'new_grad', 'junior', 'mid', 'senior', 'unknown'] as const;
export const LevelSchema = z.enum(LEVELS);
export type Level = z.infer<typeof LevelSchema>;

export const REMOTE_TYPES = ['remote_ca', 'hybrid', 'onsite', 'unknown'] as const;
export const RemoteTypeSchema = z.enum(REMOTE_TYPES);
export type RemoteType = z.infer<typeof RemoteTypeSchema>;

/** Detected posting language (R7: French postings are flagged/skipped). */
export const JOB_LANGS = ['en', 'fr', 'unknown'] as const;
export const JobLangSchema = z.enum(JOB_LANGS);
export type JobLang = z.infer<typeof JobLangSchema>;

/** Review-queue state of a job (local bookkeeping; not a SYSTEM_DESIGN §4 column but needed for `jobs.skip`). */
export const JOB_REVIEW_STATES = ['new', 'queued', 'skipped', 'applied'] as const;
export const JobReviewStateSchema = z.enum(JOB_REVIEW_STATES);
export type JobReviewState = z.infer<typeof JobReviewStateSchema>;

/**
 * Untouched result of one source fetch. `payload` is the source-specific JSON (or CSV row) and is
 * **untrusted**: adapters must validate it with their own zod schema inside `normalize`.
 */
export interface RawJob<P = unknown> {
  source: SourceId;
  /** The id the source uses for this posting (Greenhouse job id, Lever posting id, ...). */
  externalId: string;
  /** Board slug the posting was fetched from, for board sources; null for aggregators. */
  boardSlug: string | null;
  fetchedAt: string;
  payload: P;
}

/**
 * A normalized posting as produced by `JobSource.normalize` (pure: no DB ids yet).
 * Fields follow SYSTEM_DESIGN §4 JOB, plus apply/remote/ATS metadata.
 */
export const JobSchema = z.object({
  source: SourceIdSchema,
  externalId: z.string().min(1).max(200),
  /** Canonical posting URL (used for dedupe). */
  url: HttpsUrlSchema,
  /** Where the application form lives; may equal `url`. */
  applyUrl: HttpsUrlSchema,
  atsType: AtsTypeSchema,
  companyName: ShortTextSchema,
  /** Board slug when the posting is on a fillable ATS (extracted from apply URL for aggregators). */
  boardSlug: BoardSlugSchema.nullable(),
  title: ShortTextSchema,
  /** Location as displayed by the source. */
  location: z.string().max(300),
  city: z.string().max(100).nullable(),
  province: ProvinceSchema.nullable(),
  remote: RemoteTypeSchema,
  level: LevelSchema,
  roleFamily: RoleFamilySchema,
  lang: JobLangSchema,
  /** Plain text or HTML from the source. Untrusted: render only sanitized (SECURITY §4.4). */
  description: LongTextSchema,
  postedAt: IsoDateTimeSchema.nullable(),
});
export type Job = z.infer<typeof JobSchema>;

/** A job as stored in SQLite. */
export const JobRecordSchema = JobSchema.extend({
  id: IdSchema,
  companyId: IdSchema,
  /** Hash of (company, normalized title, location) for cross-source dedupe. */
  dedupeHash: z.string().min(1).max(128),
  reviewState: JobReviewStateSchema,
  discoveredAt: IsoDateTimeSchema,
});
export type JobRecord = z.infer<typeof JobRecordSchema>;

/** Result of match scoring (SYSTEM_DESIGN §4 MATCH). Missing skills are shown, never added. */
export const JobMatchSchema = z.object({
  jobId: IdSchema,
  score: z.number().int().min(0).max(100),
  matchedSkills: z.array(z.string().max(100)).max(200),
  missingSkills: z.array(z.string().max(100)).max(200),
  model: z.string().max(100),
});
export type JobMatch = z.infer<typeof JobMatchSchema>;

/** One row of the review queue. */
export const ReviewItemSchema = z.object({
  job: JobRecordSchema,
  match: JobMatchSchema.nullable(),
});
export type ReviewItem = z.infer<typeof ReviewItemSchema>;

/** Filter for `jobs.list` and the saved discovery filters. Empty arrays/omitted fields mean "any". */
export const JobFilterSchema = z
  .object({
    roleFamilies: z.array(RoleFamilySchema).max(ROLE_FAMILIES.length),
    levels: z.array(LevelSchema).max(LEVELS.length),
    provinces: z.array(ProvinceSchema).max(13),
    cities: z.array(z.string().trim().min(1).max(100)).max(50),
    remote: z.array(RemoteTypeSchema).max(REMOTE_TYPES.length),
    sources: z.array(SourceIdSchema).max(SOURCE_IDS.length),
    reviewStates: z.array(JobReviewStateSchema).max(JOB_REVIEW_STATES.length),
    minScore: z.number().int().min(0).max(100),
    /** Case-insensitive substring match on title/company. */
    text: z.string().max(200),
    limit: z.number().int().min(1).max(500),
    offset: z.number().int().min(0),
  })
  .partial()
  .strict();
export type JobFilter = z.infer<typeof JobFilterSchema>;

export const JobListResultSchema = z.object({
  items: z.array(ReviewItemSchema),
  total: z.number().int().min(0),
});
export type JobListResult = z.infer<typeof JobListResultSchema>;

// ---------------------------------------------------------------------------------------------
// Source adapter interface
// ---------------------------------------------------------------------------------------------

export interface HttpRequestOptions {
  headers?: Record<string, string>;
  /** Overrides the context signal for this request. */
  signal?: AbortSignal;
  timeoutMs?: number;
}

/**
 * Minimal outbound HTTP client handed to adapters. The real implementation enforces the host
 * allowlist (SYSTEM_DESIGN §5.2), rate limits, retries and size caps; tests pass a fake.
 * Responses are `unknown` on purpose: adapters must validate them.
 */
export interface HttpClient {
  getJson(url: string, options?: HttpRequestOptions): Promise<unknown>;
  postJson(url: string, body: unknown, options?: HttpRequestOptions): Promise<unknown>;
  /** For non-JSON sources (Job Bank CSV). */
  getText(url: string, options?: HttpRequestOptions): Promise<string>;
}

export interface SourceContext {
  http: HttpClient;
  signal: AbortSignal;
  now(): Date;
}

/**
 * One adapter per source. Per-run inputs (company slugs, saved searches, credentials) are given to the
 * adapter's factory, not through `SourceContext`.
 */
export interface JobSource {
  id: SourceId;
  fetchJobs(ctx: SourceContext): Promise<RawJob[]>;
  /** Pure. Returns null for postings that cannot be normalized (missing title/URL, non-Canada, ...). */
  normalize(raw: RawJob): Job | null;
}
