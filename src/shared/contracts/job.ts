import { z } from 'zod';
import {
  HttpsUrlSchema,
  IdSchema,
  IsoDateTimeSchema,
  LongTextSchema,
  PROVINCES,
  ProvinceSchema,
  ShortTextSchema,
} from './common';
import { AtsTypeSchema, BoardSlugSchema, type CompanyCandidate } from './company';

/**
 * Sources that yield job postings (`JobSource` adapters). The last four (M5) are board APIs whose
 * postings are prepare-only (not in `FILLABLE_ATS_TYPES`).
 */
export const SOURCE_IDS = [
  'greenhouse',
  'lever',
  'ashby',
  'adzuna',
  'jooble',
  'smartrecruiters',
  'workable',
  'recruitee',
  'workday',
] as const;
export const SourceIdSchema = z.enum(SOURCE_IDS);
export type SourceId = z.infer<typeof SourceIdSchema>;

/**
 * Sources that yield employers/boards only (`CompanySource` adapters, B0-A05). Job Bank is
 * "employer discovery only" (SYSTEM_DESIGN §2): its employers are probed for public ATS boards.
 */
export const COMPANY_SOURCE_IDS = ['jobbank'] as const;
export const CompanySourceIdSchema = z.enum(COMPANY_SOURCE_IDS);
export type CompanySourceId = z.infer<typeof CompanySourceIdSchema>;

/** Every discovery source, job or company, e.g. for the per-source settings toggles and run history. */
export const DISCOVERY_SOURCE_IDS = [...SOURCE_IDS, ...COMPANY_SOURCE_IDS] as const;
export const DiscoverySourceIdSchema = z.enum(DISCOVERY_SOURCE_IDS);
export type DiscoverySourceId = z.infer<typeof DiscoverySourceIdSchema>;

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

/**
 * Review-queue state of a job (local bookkeeping; not a SYSTEM_DESIGN §4 column but needed for `jobs.skip`).
 * `closed` (B2-04, M3-0b): the posting's board stopped listing it for 2 consecutive successful polls.
 * `removed`: a skipped job the user cleared from the Skipped view. The row stays so discovery does not
 * bring the posting back; `jobs.list` only returns removed jobs when `reviewStates` asks for them.
 */
export const JOB_REVIEW_STATES = ['new', 'queued', 'skipped', 'applied', 'closed', 'removed'] as const;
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

/** Recipient address of an email application (SYSTEM_DESIGN §3.3: "To from the posting"). */
export const ApplyEmailSchema = z.email().max(320);

const JobFieldsSchema = z.object({
  source: SourceIdSchema,
  externalId: z.string().min(1).max(200),
  /** Canonical posting URL (used for dedupe). */
  url: HttpsUrlSchema,
  /**
   * Where the application form lives; may equal `url`. Null or omitted for email-only postings
   * (nullable to match the `apply_url` column, B0-RA02).
   */
  applyUrl: HttpsUrlSchema.nullish(),
  /** Recipient for email applications (B0-A01). At least one of `applyUrl` / `applyEmail` is non-null. */
  applyEmail: ApplyEmailSchema.nullish(),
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

const hasApplyTarget = (j: { applyUrl?: string | null | undefined; applyEmail?: string | null | undefined }) =>
  j.applyUrl != null || j.applyEmail != null;
const applyTargetIssue = { message: 'a job needs an applyUrl or an applyEmail', path: ['applyUrl'] };

/**
 * A normalized posting as produced by `JobSource.normalize` (pure: no DB ids yet).
 * Fields follow SYSTEM_DESIGN §4 JOB, plus apply/remote/ATS metadata.
 */
export const JobSchema = JobFieldsSchema.refine(hasApplyTarget, applyTargetIssue);
export type Job = z.infer<typeof JobSchema>;

/** A job as stored in SQLite. */
export const JobRecordSchema = JobFieldsSchema.extend({
  id: IdSchema,
  companyId: IdSchema,
  /** Hash of (company, normalized title, location) for cross-source dedupe. */
  dedupeHash: z.string().min(1).max(128),
  reviewState: JobReviewStateSchema,
  discoveredAt: IsoDateTimeSchema,
}).refine(hasApplyTarget, applyTargetIssue);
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

/** Languages shown by default: French postings are skipped unless asked for (R7, B0-A12). */
export const DEFAULT_JOB_LANGUAGES = ['en', 'unknown'] as const satisfies readonly JobLang[];

/**
 * Postings older than this (about 3 months) are ignored: never stored by discovery, never listed.
 * Age is `postedAt`, or `discoveredAt` when the source gives no posting date. Jobs already applied
 * to are kept.
 */
export const MAX_JOB_AGE_DAYS = 90;

/** ISO cut-off: a posting dated before it is too old (`MAX_JOB_AGE_DAYS`). */
export function jobAgeCutoff(now: Date): string {
  return new Date(now.getTime() - MAX_JOB_AGE_DAYS * 86_400_000).toISOString();
}

/**
 * Filter for `jobs.list` and the saved discovery filters. Empty arrays/omitted fields mean "any",
 * except `languages`, which defaults to `['en', 'unknown']` when omitted.
 */
export const JobFilterSchema = z
  .object({
    roleFamilies: z.array(RoleFamilySchema).max(ROLE_FAMILIES.length),
    levels: z.array(LevelSchema).max(LEVELS.length),
    provinces: z.array(ProvinceSchema).max(PROVINCES.length),
    cities: z.array(z.string().trim().min(1).max(100)).max(50),
    remote: z.array(RemoteTypeSchema).max(REMOTE_TYPES.length),
    sources: z.array(SourceIdSchema).max(SOURCE_IDS.length),
    reviewStates: z.array(JobReviewStateSchema).max(JOB_REVIEW_STATES.length),
    languages: z
      .array(JobLangSchema)
      .max(JOB_LANGS.length)
      .default([...DEFAULT_JOB_LANGUAGES]),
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
 * A response with its metadata (B0-A11), so adapters can read ETag / Last-Modified (send them back as
 * If-None-Match / If-Modified-Since), Retry-After and quota headers (e.g. remaining API calls).
 * `getJson`/`postJson` bodies are `null` when the response has no parsable JSON body (e.g. `304 Not
 * Modified`); `getText` bodies are then `''`.
 */
export interface HttpResponse<B> {
  status: number;
  /** Response headers with lower-cased names. */
  headers: Readonly<Record<string, string>>;
  body: B;
}

/**
 * Minimal outbound HTTP client handed to adapters. The real implementation enforces the host
 * allowlist (SYSTEM_DESIGN §5.2), rate limits, retries and size caps; tests pass a fake.
 * Bodies are `unknown` on purpose: adapters must validate them. Every HTTP status resolves (adapters
 * check `status`, e.g. 304 or 429 + Retry-After); only network errors, timeouts, cancellation and
 * allowlist / size-cap violations reject.
 */
export interface HttpClient {
  getJson(url: string, options?: HttpRequestOptions): Promise<HttpResponse<unknown>>;
  postJson(url: string, body: unknown, options?: HttpRequestOptions): Promise<HttpResponse<unknown>>;
  /**
   * POST of `application/x-www-form-urlencoded` string fields (OAuth token/revoke endpoints, B2-03).
   * Same guarantees as `postJson`; the response body is parsed as JSON like `postJson`.
   */
  postForm(url: string, fields: Record<string, string>, options?: HttpRequestOptions): Promise<HttpResponse<unknown>>;
  /** For non-JSON sources (Job Bank CSV). */
  getText(url: string, options?: HttpRequestOptions): Promise<HttpResponse<string>>;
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

/**
 * An adapter that discovers employers/boards instead of postings (B0-A05), e.g. Job Bank employers
 * probed for Greenhouse/Lever/Ashby boards. Candidates are untrusted: validate them with
 * `CompanyCandidateSchema` before they enter the registry.
 */
export interface CompanySource {
  id: CompanySourceId;
  fetchCompanies(ctx: SourceContext): Promise<CompanyCandidate[]>;
}
