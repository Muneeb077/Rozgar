import { BoardSlugSchema, type AtsType } from '../../shared/contracts';

/** A public board found in a URL. */
export interface DetectedBoard {
  atsType: 'greenhouse' | 'lever' | 'ashby';
  slug: string;
}

const hostIs = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/** First path segments that are routes, not board slugs. */
const RESERVED = new Set(['embed', 'v0', 'v1', 'api', 'jobs', 'job', 'boards', 'posting-api', 'job-board', 'apply', 'search']);

function validSlug(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (RESERVED.has(decoded.toLowerCase())) return null;
  const parsed = BoardSlugSchema.safeParse(decoded);
  return parsed.success ? parsed.data : null;
}

function parseUrl(value: string): URL | null {
  if (typeof value !== 'string' || value.length > 4096) return null;
  try {
    const u = new URL(value.trim());
    return u.protocol === 'https:' || u.protocol === 'http:' ? u : null;
  } catch {
    return null;
  }
}

/**
 * Detects a Greenhouse / Lever / Ashby board in any apply or posting URL (company-registry growth from
 * aggregator results, SYSTEM_DESIGN §2). Host checks are exact-suffix, so `greenhouse.io.evil.com` and
 * `evilgreenhouse.io` are rejected. Returns null for anything else, including custom career domains.
 */
export function detectBoard(url: string): DetectedBoard | null {
  const u = parseUrl(url);
  if (!u) return null;
  const host = u.hostname.toLowerCase();
  const seg = u.pathname.split('/').filter((s) => s !== '');

  if (hostIs(host, 'greenhouse.io')) {
    // boards-api.greenhouse.io/v1/boards/{slug}/jobs
    if (host === 'boards-api.greenhouse.io' || host === 'api.greenhouse.io') {
      const i = seg.indexOf('boards');
      const slug = validSlug(i >= 0 ? seg[i + 1] : null);
      return slug ? { atsType: 'greenhouse', slug } : null;
    }
    // boards.greenhouse.io/embed/job_app?for={slug}&token=..., job-boards.greenhouse.io/embed/job_board?for=
    if (seg[0] === 'embed') {
      const slug = validSlug(u.searchParams.get('for'));
      return slug ? { atsType: 'greenhouse', slug } : null;
    }
    // boards.greenhouse.io/{slug}/jobs/{id}, job-boards(.eu).greenhouse.io/{slug}
    if (/^(boards|job-boards)(\.[a-z]{2})?\.greenhouse\.io$/.test(host)) {
      const slug = validSlug(seg[0]);
      return slug ? { atsType: 'greenhouse', slug } : null;
    }
    return null;
  }
  if (hostIs(host, 'lever.co')) {
    // api.lever.co/v0/postings/{slug}
    if (host === 'api.lever.co' || host === 'api.eu.lever.co') {
      const i = seg.indexOf('postings');
      const slug = validSlug(i >= 0 ? seg[i + 1] : null);
      return slug ? { atsType: 'lever', slug } : null;
    }
    // jobs.lever.co/{slug}/{id}[/apply], jobs.eu.lever.co/{slug}
    if (host === 'jobs.lever.co' || host === 'jobs.eu.lever.co') {
      const slug = validSlug(seg[0]);
      return slug ? { atsType: 'lever', slug } : null;
    }
    return null;
  }
  if (hostIs(host, 'ashbyhq.com')) {
    // api.ashbyhq.com/posting-api/job-board/{slug}
    if (host === 'api.ashbyhq.com') {
      const i = seg.indexOf('job-board');
      const slug = validSlug(i >= 0 ? seg[i + 1] : null);
      return slug ? { atsType: 'ashby', slug } : null;
    }
    // jobs.ashbyhq.com/{slug}/{id}[/application]
    if (host === 'jobs.ashbyhq.com') {
      const slug = validSlug(seg[0]);
      return slug ? { atsType: 'ashby', slug } : null;
    }
    return null;
  }
  return null;
}

/** ATS type of a posting URL: the three fillable boards, Workday, or `other`. */
export function detectAtsType(url: string): AtsType {
  const board = detectBoard(url);
  if (board) return board.atsType;
  const u = parseUrl(url);
  if (u && (hostIs(u.hostname.toLowerCase(), 'myworkdayjobs.com') || hostIs(u.hostname.toLowerCase(), 'myworkdaysite.com'))) {
    return 'workday';
  }
  return 'other';
}
