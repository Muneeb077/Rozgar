import {
  ApplyEmailSchema,
  BoardSlugSchema,
  HttpsUrlSchema,
  JobSchema,
  type AtsType,
  type Job,
  type SourceId,
} from '../../shared/contracts';
import { classifyRoleFamily, inferLevel } from './classify';
import { canonicalUrl } from './dedupe';
import { htmlToText, inlineText, normalizeWhitespace } from './html';
import { detectLanguage } from './language';
import { parseLocation, titleWorkplaceHint, type LocationHints } from './location';

/** Source-independent fields an adapter extracts from its (already shape-checked) payload. */
export interface JobDraft {
  source: SourceId;
  externalId: string;
  url: string | null | undefined;
  applyUrl?: string | null;
  applyEmail?: string | null;
  atsType: AtsType;
  companyName: string | null | undefined;
  boardSlug: string | null | undefined;
  title: string | null | undefined;
  /** Location strings, primary first (secondary/all locations after). */
  locations: ReadonlyArray<string | null | undefined>;
  locationHints?: LocationHints;
  /** HTML description (preferred) ... */
  descriptionHtml?: string | null;
  /** ... or plain text when the source has no HTML. */
  descriptionText?: string | null;
  department?: string | null;
  postedAt?: unknown;
}

export type DropReason = 'invalid' | 'not_canada';

export type AssembleResult = { ok: true; job: Job } | { ok: false; reason: DropReason; detail: string };

/** https URL that passes the contract (http upgraded, tracking parameters removed), else null. */
export function toPostingUrl(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const canon = canonicalUrl(value);
  if (canon === null) return null;
  return HttpsUrlSchema.safeParse(canon).success ? canon : null;
}

/**
 * ISO-8601 UTC from a source timestamp: epoch milliseconds (Lever), epoch seconds, or a date string.
 * Strings without a zone (Jooble) are read as UTC. Implausible dates (before 2000, after 2100) -> null.
 */
export function toIsoDateTime(value: unknown): string | null {
  let ms: number;
  if (typeof value === 'number' && Number.isFinite(value)) {
    ms = value < 1e11 ? value * 1000 : value;
  } else if (typeof value === 'string' && value.trim() !== '') {
    let s = value.trim();
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) s += 'Z';
    // Fractional seconds beyond milliseconds (`.0000000`) are not parsed by every engine.
    s = s.replace(/(\.\d{3})\d+/, '$1');
    ms = Date.parse(s);
  } else {
    return null;
  }
  if (!Number.isFinite(ms)) return null;
  const year = new Date(ms).getUTCFullYear();
  if (year < 2000 || year > 2100) return null;
  return new Date(ms).toISOString();
}

export function toApplyEmail(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const parsed = ApplyEmailSchema.safeParse(value.trim().toLowerCase());
  return parsed.success ? parsed.data : null;
}

/**
 * Finds an application email in a posting text ("send your resume to jobs@acme.ca"). Accommodation /
 * privacy contacts are ignored. Only aggregator adapters use this: board postings apply via the form.
 */
export function extractApplyEmail(text: string): string | null {
  const re = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}/g;
  for (const m of text.slice(0, 50_000).matchAll(re)) {
    const before = text.slice(Math.max(0, m.index - 120), m.index).toLowerCase();
    if (/accommodat|accessib|privacy|confidentialit|adaptation/.test(before)) continue;
    if (!/\b(apply|application|resume|résumé|cv|candidature|postuler|send|submit|email|e-mail|courriel)\b/.test(before)) continue;
    const email = toApplyEmail(m[0]);
    if (email) return email;
  }
  return null;
}

/** Builds a contract-valid `Job` from a draft, or says why the posting is dropped. Pure. */
export function assembleJobDetailed(d: JobDraft): AssembleResult {
  const fail = (reason: DropReason, detail: string): AssembleResult => ({ ok: false, reason, detail });
  const title = inlineText(d.title ?? '', 300);
  if (title === '') return fail('invalid', 'missing title');
  const companyName = inlineText(d.companyName ?? '', 300);
  if (companyName === '') return fail('invalid', 'missing company');
  const url = toPostingUrl(d.url);
  if (url === null) return fail('invalid', 'missing or unsafe url');
  const applyUrl = d.applyUrl === undefined ? url : toPostingUrl(d.applyUrl) ?? url;

  const locations = d.locations
    .filter((l): l is string => typeof l === 'string')
    .map((l) => inlineText(l, 300))
    .filter((l) => l !== '');
  const uniqueLocations = [...new Set(locations)];
  const hints: LocationHints = {
    country: d.locationHints?.country ?? null,
    workplace: d.locationHints?.workplace ?? titleWorkplaceHint(title),
  };
  const place = parseLocation(uniqueLocations, hints);
  if (place.canada === 'no') return fail('not_canada', uniqueLocations.join('; ') || '(no location)');

  const description =
    d.descriptionHtml != null && d.descriptionHtml !== ''
      ? htmlToText(d.descriptionHtml)
      : htmlToText(normalizeWhitespace(d.descriptionText ?? ''));
  const boardSlug = d.boardSlug == null ? null : BoardSlugSchema.safeParse(d.boardSlug);

  const candidate: Job = {
    source: d.source,
    externalId: d.externalId.slice(0, 200),
    url,
    applyUrl,
    applyEmail: toApplyEmail(d.applyEmail),
    atsType: d.atsType,
    companyName,
    boardSlug: boardSlug?.success ? boardSlug.data : null,
    title,
    location: uniqueLocations.join('; ').slice(0, 300),
    city: place.city,
    province: place.province,
    remote: place.remote,
    level: inferLevel(title),
    roleFamily: classifyRoleFamily(title, d.department),
    lang: detectLanguage(title, description),
    description,
    postedAt: toIsoDateTime(d.postedAt),
  };
  const parsed = JobSchema.safeParse(candidate);
  if (!parsed.success) return fail('invalid', parsed.error.issues[0]?.message ?? 'schema');
  return { ok: true, job: parsed.data };
}

export function assembleJob(d: JobDraft): Job | null {
  const r = assembleJobDetailed(d);
  return r.ok ? r.job : null;
}
