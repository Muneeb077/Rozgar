import { createHash } from 'node:crypto';
import { companyNameKey, FILLABLE_ATS_TYPES, type Job } from '../../shared/contracts';
import { parseLocation } from './location';
import { foldWords } from './text';

/**
 * Cross-source dedupe (SYSTEM_DESIGN §2): a hash of (company, normalized title, location) plus the
 * canonical posting URL. The same Greenhouse posting found again through Adzuna collapses to one job.
 */

const TITLE_SYNONYMS: ReadonlyArray<[RegExp, string]> = [
  [/\bsr\b/g, 'senior'],
  [/\bsnr\b/g, 'senior'],
  [/\bjr\b/g, 'junior'],
  [/\bjnr\b/g, 'junior'],
  [/\bint\b/g, 'intermediate'],
  [/\bmgr\b/g, 'manager'],
  [/\beng\b/g, 'engineer'],
  [/\bdev\b/g, 'developer'],
  [/\bfull stack\b/g, 'fullstack'],
  [/\bco op\b/g, 'coop'],
];

/** Parenthesized / bracketed qualifiers that differ between sources: `(Remote)`, `[REQ-123]`, `(Canada)`. */
const QUALIFIER_RE = /\(([^()]*)\)|\[([^[\]]*)\]/g;

/** True for qualifiers that only say where/how/which requisition: `Remote`, `Canada`, `Toronto, ON`, `R-1234`. */
function isPlaceOrIdQualifier(content: string): boolean {
  const c = content.trim();
  if (c === '') return true;
  if (/^[a-z]{0,6}[-_ ]?\d[\w-]*$/i.test(c)) return true;
  if (/^(remote|hybrid|hybride|on-?site|in[- ]office|t[ée]l[ée]travail|contract|contractor|permanent|full[- ]time|part[- ]time)$/i.test(c)) return true;
  const loc = parseLocation(c);
  return loc.canada !== 'unknown' || loc.remote !== 'unknown';
}

export function normalizeTitle(title: string): string {
  let t = title.replace(QUALIFIER_RE, (m, a?: string, b?: string) => (isPlaceOrIdQualifier(a ?? b ?? '') ? ' ' : m));
  // Trailing location/workplace qualifiers after a dash: `Developer - Remote`, `Analyst – Toronto, ON`.
  t = t.replace(/\s[-–—|]\s*(remote|hybrid|onsite|on-site|canada|toronto|vancouver|montr[ée]al|calgary|ottawa)\b.*$/i, '');
  let w = foldWords(t);
  for (const [re, rep] of TITLE_SYNONYMS) w = w.replace(re, rep);
  return w.replace(/\s+/g, ' ').trim();
}

/**
 * Location part of the dedupe key: city+province when known; `canada` for country-wide postings
 * (`Remote - Canada` from a board and `Canada` from an aggregator are the same posting); else the text.
 */
export function locationKey(job: Pick<Job, 'city' | 'province' | 'remote' | 'location'>): string {
  if (job.city !== null || job.province !== null) {
    return `${job.city === null ? '' : foldWords(job.city)}|${job.province ?? ''}`;
  }
  if (job.remote === 'remote_ca' || parseLocation(job.location).canada === 'yes') return 'canada';
  return foldWords(job.location);
}

/** Legal-form words aggregators append to the brand name (`Geotab Inc.`, `Shopify Ltd/Ltée`). */
const LEGAL_SUFFIXES = new Set([
  'inc',
  'incorporated',
  'ltd',
  'limited',
  'ltée',
  'ltee',
  'corp',
  'corporation',
  'llc',
  'llp',
  'ulc',
  'co',
  'company',
]);

/**
 * Company part of the dedupe key: `companyNameKey` with trailing legal-form words removed, so the
 * board's `Geotab` and the aggregator's `Geotab Inc.` match (B1-A03). Used for the dedupe hash only;
 * the registry's `companyNameKey` contract is unchanged. A name that is only a legal form is kept.
 */
export function dedupeCompanyKey(name: string): string {
  const words = companyNameKey(name).split(' ');
  while (words.length > 1 && LEGAL_SUFFIXES.has(words[words.length - 1]!)) words.pop();
  return words.join(' ');
}

/** Stable SHA-256 hex (64 chars, within the contract's 128). */
export function dedupeHash(job: Pick<Job, 'companyName' | 'title' | 'city' | 'province' | 'remote' | 'location'>): string {
  const key = [dedupeCompanyKey(job.companyName), normalizeTitle(job.title), locationKey(job)].join('\u0000');
  return createHash('sha256').update(key, 'utf8').digest('hex');
}

/** Query parameters that only track where a click came from. */
const TRACKING_PARAMS = new Set([
  'gh_src', 'source', 'src', 'ref', 'referrer', 'lever-source', 'lever-origin', 'lever-via', 'fbclid', 'gclid',
  'msclkid', 'mc_cid', 'mc_eid', 'trk', 'trackingid', 'refid', 'ashby_jid_source', 'utm', 'campaign', 'se',
]);

/**
 * Canonical form of a posting URL: https, lower-case host without `www.`, no fragment, no default port,
 * no tracking parameters, remaining parameters sorted, no trailing slash. Returns null for anything that
 * is not an http(s) URL.
 */
export function canonicalUrl(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  u.protocol = 'https:';
  u.username = '';
  u.password = '';
  u.hash = '';
  u.port = '';
  u.hostname = u.hostname.toLowerCase().replace(/^www\./, '');
  const kept = [...u.searchParams.entries()]
    .filter(([k]) => {
      const key = k.toLowerCase();
      return !key.startsWith('utm_') && !TRACKING_PARAMS.has(key);
    })
    .sort(([a, av], [b, bv]) => (a === b ? av.localeCompare(bv) : a.localeCompare(b)));
  u.search = '';
  for (const [k, v] of kept) u.searchParams.append(k, v);
  if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, '');
  return u.toString();
}

const FILLABLE = new Set<string>(FILLABLE_ATS_TYPES);

/** Lower rank wins: a posting on a fillable board beats the same posting seen through an aggregator. */
function rank(job: Job): number {
  if (FILLABLE.has(job.source)) return 0;
  if (FILLABLE.has(job.atsType)) return 1;
  return 2;
}

export interface DedupeResult<T extends Job> {
  unique: T[];
  /** Each dropped job with the job it duplicates. */
  duplicates: Array<{ dropped: T; keptAs: T }>;
}

/**
 * Collapses jobs that share a dedupe hash or a canonical URL. Order is preserved (first occurrence of
 * each group keeps its position); within a group the board-sourced posting is kept.
 */
export function dedupeJobs<T extends Job>(jobs: readonly T[]): DedupeResult<T> {
  const groupOf = new Map<string, number>();
  const groups: T[][] = [];
  for (const job of jobs) {
    const keys = [`h:${dedupeHash(job)}`];
    const canon = canonicalUrl(job.url);
    if (canon) keys.push(`u:${canon}`);
    const existing = keys.map((k) => groupOf.get(k)).find((g) => g !== undefined);
    const idx = existing ?? groups.push([]) - 1;
    groups[idx]?.push(job);
    for (const k of keys) if (!groupOf.has(k)) groupOf.set(k, idx);
  }
  const unique: T[] = [];
  const duplicates: Array<{ dropped: T; keptAs: T }> = [];
  for (const group of groups) {
    const kept = group.reduce((best, j) => (rank(j) < rank(best) ? j : best));
    unique.push(kept);
    for (const j of group) if (j !== kept) duplicates.push({ dropped: j, keptAs: kept });
  }
  return { unique, duplicates };
}
