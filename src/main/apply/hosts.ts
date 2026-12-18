/**
 * Which URLs the apply orchestrator may fill (SECURITY §4.6). Fillers only run on these exact hosts,
 * over https, without credentials or a non-default port. Every other host (Workday, LinkedIn,
 * Indeed, a company careers site embedding Greenhouse, ...) is "prepare-only": the link is opened in
 * the system browser and nothing is filled.
 */
import type { FILLABLE_ATS_TYPES } from '../../shared/contracts/company';

export type FillableAts = (typeof FILLABLE_ATS_TYPES)[number];

/** Exact host -> ATS. No subdomain matching: `evil.jobs.lever.co` is not Lever's job board. */
export const FILLABLE_ATS_HOSTS: Readonly<Record<string, FillableAts>> = Object.freeze({
  'job-boards.greenhouse.io': 'greenhouse',
  'boards.greenhouse.io': 'greenhouse',
  'jobs.lever.co': 'lever',
  'jobs.ashbyhq.com': 'ashby',
});

/**
 * M5-2: ATS types Rozgar polls but never fills. A job of one of these types is prepare-only whatever
 * its URL says (defence in depth: their adapters only produce their own hosts anyway).
 */
export const PREPARE_ONLY_ATS_TYPES: ReadonlySet<string> = new Set(['workday', 'smartrecruiters', 'workable', 'recruitee']);

export function isPrepareOnlyAts(atsType: string): boolean {
  return PREPARE_ONLY_ATS_TYPES.has(atsType);
}

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** The ATS whose filler may run on `url`, or null (prepare-only / refuse). */
export function detectFillableAts(url: string): FillableAts | null {
  const u = parse(url);
  if (!u || u.protocol !== 'https:' || u.username !== '' || u.password !== '' || u.port !== '') return null;
  return FILLABLE_ATS_HOSTS[u.hostname.toLowerCase()] ?? null;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const LEVER_POSTING = new RegExp(`^/([^/]+)/(${UUID})(?:/(apply|thanks))?/?$`, 'i');
const ASHBY_POSTING = new RegExp(`^/([^/]+)/(${UUID})(?:/(application))?/?$`, 'i');
const GREENHOUSE_POSTING = /^\/([^/]+)\/jobs\/(\d+)(?:\/(confirmation))?\/?$/i;

/**
 * The page that holds the application form for a posting URL: Lever's `/apply`, Ashby's
 * `/application`; Greenhouse shows the form on the posting page itself. Returns null when the URL
 * isn't a single posting (a board index, a search page), which is then prepare-only.
 */
export function applicationFormUrl(url: string): string | null {
  const ats = detectFillableAts(url);
  const u = parse(url);
  if (!ats || !u) return null;
  const out = new URL(u.origin);
  out.search = u.search;
  if (ats === 'greenhouse') {
    const m = GREENHOUSE_POSTING.exec(u.pathname);
    if (!m) return null;
    out.pathname = `/${m[1]}/jobs/${m[2]}`;
  } else if (ats === 'lever') {
    const m = LEVER_POSTING.exec(u.pathname);
    if (!m) return null;
    out.pathname = `/${m[1]}/${m[2]}/apply`;
  } else {
    const m = ASHBY_POSTING.exec(u.pathname);
    if (!m) return null;
    out.pathname = `/${m[1]}/${m[2]}/application`;
  }
  return out.toString();
}
