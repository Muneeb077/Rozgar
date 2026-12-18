import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema, isPublicHostname, ProvinceSchema, ShortTextSchema } from './common';

/**
 * Applicant tracking system a company's postings live on. Only the first three are fillable.
 * SmartRecruiters, Workable and Recruitee (M5) are polled like Workday: prepare-only, never filled.
 */
export const ATS_TYPES = ['greenhouse', 'lever', 'ashby', 'workday', 'other', 'smartrecruiters', 'workable', 'recruitee'] as const;
export const AtsTypeSchema = z.enum(ATS_TYPES);
export type AtsType = z.infer<typeof AtsTypeSchema>;

/** ATS types whose public boards Rozgar polls and whose forms it can pre-fill. */
export const FILLABLE_ATS_TYPES = ['greenhouse', 'lever', 'ashby'] as const satisfies readonly AtsType[];

/**
 * ATS types with a public job-board API that discovery polls (M5): the fillable three plus the
 * prepare-only SmartRecruiters, Workable, Recruitee and Workday. A company on any of these, with a
 * board slug, can be watched in `board` mode; every other link is watched in `page` mode.
 */
export const POLLED_ATS_TYPES = [
  'greenhouse',
  'lever',
  'ashby',
  'smartrecruiters',
  'workable',
  'recruitee',
  'workday',
] as const satisfies readonly AtsType[];
export const PolledAtsTypeSchema = z.enum(POLLED_ATS_TYPES);
export type PolledAtsType = z.infer<typeof PolledAtsTypeSchema>;

export function isPolledAtsType(value: string): value is PolledAtsType {
  return (POLLED_ATS_TYPES as readonly string[]).includes(value);
}

/** How a company entered the registry (SYSTEM_DESIGN §2, company registry). `import`: the M5 spreadsheet import. */
export const COMPANY_DISCOVERY_ORIGINS = ['seed', 'adzuna', 'jooble', 'jobbank', 'manual', 'import'] as const;
export const CompanyDiscoveryOriginSchema = z.enum(COMPANY_DISCOVERY_ORIGINS);
export type CompanyDiscoveryOrigin = z.infer<typeof CompanyDiscoveryOriginSchema>;

/**
 * Board slug as used in Greenhouse/Lever/Ashby URLs. Slugs are case-insensitive on every supported ATS,
 * so they are normalized to lower case (B0-A06): `Stripe` and `stripe` are the same board.
 */
export const BoardSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(100)
  .regex(/^[a-z0-9][a-z0-9._-]*$/, 'invalid board slug');

/**
 * The original-case board identifier an API needs when it differs from the lower-case `boardSlug`
 * (M5): the Workday site, or the SmartRecruiters company identifier. Same characters as a Workday site.
 */
export const BoardRefSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/, 'invalid board ref');

// ---------------------------------------------------------------------------------------------
// Board identity (M5). The M5-1 importer and the M5-2 adapters must agree on this table:
//
// | ATS                        | boardSlug (lower case, unique per ATS)  | boardRef                    | API host                           |
// |----------------------------|-----------------------------------------|-----------------------------|------------------------------------|
// | greenhouse / lever / ashby | as before M5                            | null                        | fixed (existing)                   |
// | smartrecruiters            | company identifier, lower-cased         | identifier, original case   | api.smartrecruiters.com            |
// | workable                   | account subdomain                       | null                        | apply.workable.com                 |
// | recruitee                  | company subdomain                       | null                        | {slug}.recruitee.com               |
// | workday                    | `{tenant}.wd{N}.{site lower-cased}`     | site, original case         | {tenant}.wd{N}.myworkdayjobs.com   |
//
// Build identities only with `smartRecruitersBoard` / `workdayBoard` and hosts only with
// `boardApiHost`: they validate strictly, so a slug can never name another host.
// ---------------------------------------------------------------------------------------------

/** One DNS label, lower case: Workday tenants, Recruitee companies and Workable accounts. */
const SUBDOMAIN_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const WORKDAY_SITE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const WORKDAY_SLUG_RE = /^([a-z0-9][a-z0-9-]{0,62})\.wd([1-9][0-9]{0,2})\.([a-z0-9][a-z0-9_-]{0,99})$/;
const SMARTRECRUITERS_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;

/** Fixed API hosts of the boards whose host does not depend on the company. */
export const BOARD_API_HOSTS = {
  greenhouse: 'boards-api.greenhouse.io',
  lever: 'api.lever.co',
  ashby: 'api.ashbyhq.com',
  smartrecruiters: 'api.smartrecruiters.com',
  workable: 'apply.workable.com',
} as const satisfies Partial<Record<PolledAtsType, string>>;

export interface BoardIdentity {
  boardSlug: string;
  boardRef: string | null;
}

/** True when `slug` is already a normalized, valid `BoardSlugSchema` value (no trimming or lower-casing needed). */
function isCanonicalSlug(slug: string): boolean {
  const parsed = BoardSlugSchema.safeParse(slug);
  return parsed.success && parsed.data === slug;
}

/**
 * Workday board identity from the parts of `https://{tenant}.wd{n}.myworkdayjobs.com/[{locale}/]{site}`.
 * Null when a part is invalid (tenant `^[a-z0-9][a-z0-9-]{0,62}$`, n 1..999, site
 * `^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$`) or the slug would exceed `BoardSlugSchema`'s 100 chars.
 */
export function workdayBoard(tenant: string, n: number, site: string): { boardSlug: string; boardRef: string } | null {
  if (!SUBDOMAIN_RE.test(tenant) || !Number.isInteger(n) || n < 1 || n > 999 || !WORKDAY_SITE_RE.test(site)) return null;
  const boardSlug = `${tenant}.wd${n}.${site.toLowerCase()}`;
  return isCanonicalSlug(boardSlug) ? { boardSlug, boardRef: site } : null;
}

/** Tenant, n and lower-cased site of a Workday slug; null when it is not one `workdayBoard` makes. */
function splitWorkdaySlug(slug: string): { tenant: string; n: number; siteLower: string } | null {
  if (!isCanonicalSlug(slug)) return null;
  const m = WORKDAY_SLUG_RE.exec(slug);
  if (!m) return null;
  return { tenant: m[1]!, n: Number(m[2]), siteLower: m[3]! };
}

/**
 * The parts of a stored Workday board, for the M5-2 adapter. `ref` is the original-case site and must
 * match the slug's site case-insensitively. Null when either is invalid.
 */
export function parseWorkdaySlug(
  slug: string,
  ref: string | null,
): { tenant: string; n: number; site: string; host: string } | null {
  const parts = splitWorkdaySlug(slug);
  if (!parts || ref === null || !WORKDAY_SITE_RE.test(ref) || ref.toLowerCase() !== parts.siteLower) return null;
  const host = `${parts.tenant}.wd${parts.n}.myworkdayjobs.com`;
  return isPublicHostname(host) ? { tenant: parts.tenant, n: parts.n, site: ref, host } : null;
}

/** SmartRecruiters board identity from a company identifier (e.g. `BantrelCo1`); null when invalid. */
export function smartRecruitersBoard(companyIdentifier: string): { boardSlug: string; boardRef: string } | null {
  if (!SMARTRECRUITERS_ID_RE.test(companyIdentifier)) return null;
  const boardSlug = companyIdentifier.toLowerCase();
  return isCanonicalSlug(boardSlug) ? { boardSlug, boardRef: companyIdentifier } : null;
}

/**
 * The API host a board is polled on, or null when the slug is not valid for that ATS (or the ATS has
 * no API). Per-company hosts (Recruitee, Workday) are built only here, from strictly validated slugs.
 */
export function boardApiHost(atsType: AtsType, slug: string): string | null {
  if (!isCanonicalSlug(slug)) return null;
  switch (atsType) {
    case 'greenhouse':
    case 'lever':
    case 'ashby':
    case 'smartrecruiters':
      return BOARD_API_HOSTS[atsType];
    case 'workable':
      return SUBDOMAIN_RE.test(slug) ? BOARD_API_HOSTS.workable : null;
    case 'recruitee':
      return SUBDOMAIN_RE.test(slug) ? `${slug}.recruitee.com` : null;
    case 'workday': {
      const parts = splitWorkdaySlug(slug);
      return parts ? `${parts.tenant}.wd${parts.n}.myworkdayjobs.com` : null;
    }
    case 'other':
      return null;
  }
}

/**
 * Normalized company name used to deduplicate the registry (B0-A06), e.g. `Acme, Inc.` -> `acme inc`.
 * Unicode-normalized (NFKC), lower-cased, every run of characters that are not letters, combining marks
 * or digits collapsed to one space. Combining marks are kept (B0-RA05): Devanagari, Arabic, Hebrew or
 * Thai vowel signs distinguish names. Trimmed after truncation so the key is idempotent.
 */
export function companyNameKey(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim()
    .slice(0, 300)
    .trim();
}

export const CompanyNameKeySchema = z
  .string()
  .min(1)
  .max(300)
  .refine((k) => companyNameKey(k) === k, { message: 'name key must be normalized with companyNameKey' });

// ---------------------------------------------------------------------------------------------
// Watchlist (M5)
// ---------------------------------------------------------------------------------------------

/**
 * How a company is watched (M5):
 * - `board`: it has an API job board (`POLLED_ATS_TYPES` + `boardSlug`) that discovery polls;
 * - `page`: change alerts on its `careersUrl` (M5-3 watcher). No job is ever created from a page.
 */
export const WATCH_MODES = ['board', 'page'] as const;
export const WatchModeSchema = z.enum(WATCH_MODES);
export type WatchMode = z.infer<typeof WatchModeSchema>;

export const WATCH_STATUSES = ['ok', 'needs_review', 'unreachable'] as const;
export const WatchStatusSchema = z.enum(WATCH_STATUSES);
export type WatchStatus = z.infer<typeof WatchStatusSchema>;

/**
 * Short machine reason for `needs_review` / `unreachable` (and for import review rows). The UI
 * (M5-4) has a plain-language text for each one.
 * - `no_link`: no (valid) careers link; `not_a_careers_page`: a known junk host or path;
 * - `shared_link`: one page URL shared by many different companies; `job_aggregator`: LinkedIn, Indeed, ...;
 * - `no_https`: an `http:` link whose `https:` version fails; `redirects_elsewhere`: redirects to another host;
 * - `needs_javascript`: the page is a JavaScript shell; `robots_disallowed`: robots.txt forbids it;
 * - `http_error`, `too_large`, `not_html`: what the last fetch answered;
 * - `unconfirmed_board`: a per-company-host board (Recruitee, Workday) found in an aggregator job ad,
 *   added switched off until the user turns it on (B5-B02).
 */
export const WATCH_STATUS_REASONS = [
  'no_link',
  'not_a_careers_page',
  'shared_link',
  'job_aggregator',
  'no_https',
  'redirects_elsewhere',
  'needs_javascript',
  'robots_disallowed',
  'http_error',
  'too_large',
  'not_html',
  'unconfirmed_board',
] as const;
export const WatchStatusReasonSchema = z.enum(WATCH_STATUS_REASONS);
export type WatchStatusReason = z.infer<typeof WatchStatusReasonSchema>;

/**
 * A stored careers or website link (M5): an absolute `http:` or `https:` URL on a public host, at most
 * 2048 chars, without credentials. `http:` is kept as the spreadsheet gave it; the HTTP client is
 * https-only, so the watcher fetches the `https:` version.
 */
export const WatchUrlSchema = z
  .url({ protocol: /^https?$/ })
  .max(2048)
  .refine(
    (value) => {
      try {
        const u = new URL(value);
        return u.username === '' && u.password === '' && isPublicHostname(u.hostname);
      } catch {
        return false;
      }
    },
    { message: 'URL must point to a public host and must not contain credentials' },
  );
export type WatchUrl = z.infer<typeof WatchUrlSchema>;

/** A city as given by the import (trimmed, bounded like `JobRecord.city`). */
export const CompanyCitySchema = z.string().trim().min(1).max(100);

/** The spreadsheet's raw "Link Type" column: a hint only, never trusted for classification. */
export const LinkTypeHintSchema = z.string().trim().min(1).max(40);

export const CompanySchema = z.object({
  id: IdSchema,
  name: ShortTextSchema,
  /** `companyNameKey(name)`; unique among slug-less companies so they are not duplicated (B0-RA05). */
  nameKey: CompanyNameKeySchema,
  atsType: AtsTypeSchema,
  /** Null for companies without a public board (e.g. an Adzuna employer on Workday). */
  boardSlug: BoardSlugSchema.nullable(),
  /** M5: original-case identifier the API needs (Workday site, SmartRecruiters company); see the board identity table. */
  boardRef: BoardRefSchema.nullable(),
  discoveredVia: CompanyDiscoveryOriginSchema,
  lastPolledAt: IsoDateTimeSchema.nullable(),
  /**
   * Soft delete (B0-A07). Companies with job/application history are never hard-deleted; an archived
   * company is no longer polled and its postings are hidden from discovery.
   */
  archivedAt: IsoDateTimeSchema.nullable(),
  /** M5: the company's careers page (the `page` watch target). */
  careersUrl: WatchUrlSchema.nullable(),
  website: WatchUrlSchema.nullable(),
  province: ProvinceSchema.nullable(),
  city: CompanyCitySchema.nullable(),
  linkTypeHint: LinkTypeHintSchema.nullable(),
  watchMode: WatchModeSchema,
  /**
   * M5: the user's on/off switch, separate from `archivedAt` ("off" is the user's choice; archived
   * means the board is gone or answered 404). Discovery and the watcher skip disabled companies.
   */
  enabled: z.boolean(),
  watchStatus: WatchStatusSchema,
  /** Set with `needs_review` / `unreachable`; null when `ok`. */
  watchStatusReason: WatchStatusReasonSchema.nullable(),
  /** The `import_batch` that added the company; null for companies from discovery. */
  importBatchId: IdSchema.nullable(),
  /**
   * The user removed the company from the watchlist: no longer polled, watched or listed, and its
   * postings are hidden. Null for every company the user has not removed.
   */
  removedAt: IsoDateTimeSchema.nullable().default(null),
});
export type Company = z.infer<typeof CompanySchema>;

/**
 * An employer/board found by a `CompanySource` (e.g. a Job Bank employer probed for a public
 * Greenhouse/Lever/Ashby board). Untrusted until validated with this schema.
 */
export const CompanyCandidateSchema = z.object({
  name: ShortTextSchema,
  atsType: AtsTypeSchema,
  boardSlug: BoardSlugSchema.nullable(),
  /** M5: see the board identity table (SmartRecruiters / Workday only). */
  boardRef: BoardRefSchema.nullish(),
});
export type CompanyCandidate = z.infer<typeof CompanyCandidateSchema>;
