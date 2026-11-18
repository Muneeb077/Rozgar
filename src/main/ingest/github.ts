/**
 * GitHub ingestor (SYSTEM_DESIGN §2 "Ingestion"): the public repositories of one user, through the
 * M1-1 `HttpClient` (host `api.github.com` only). Per repository: name, description, topics, languages
 * (bytes -> %), stars, last push and the README (`/repos/{owner}/{repo}/readme`, base64 -> Markdown ->
 * plain text, size-capped). Forks and archived repositories are skipped by default.
 *
 * Rate limits: `x-ratelimit-remaining` / `x-ratelimit-reset` are tracked on every response. When the
 * budget runs low, the remaining repositories are imported from the list data alone (no languages /
 * README) and a warning says so; a limit hit on the very first page is fatal (`rate_limited`).
 * Everything fetched is untrusted data: cleaned, capped, never interpreted.
 */
import { ContentItemIdSchema, type ContentItem } from '../../shared/contracts/content';
import type { HttpClient, HttpResponse } from '../../shared/contracts/job';
import type { Logger } from '../log/logger';
import { isHttpClientError } from '../net/errors';
import { inlineText } from '../pipeline/html';
import { withRetry, type RetryOptions } from '../net/retry';
import { IngestError, fromHttpError } from './errors';
import { markdownToText } from './markdown';
import type { IngestCandidates } from './merge';
import { capLength, cleanLine, cleanText, firstParagraph, MAX_ITEM_TEXT, safeHttpsUrl, slug, summaryBullet, Warnings } from './sanitize';

export const GITHUB_API = 'https://api.github.com';
const GITHUB_USER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const REPO_NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;
/** GitHub topic format: lower case, digits and hyphens, at most 50 characters. */
const TOPIC_RE = /^[a-z0-9][a-z0-9-]{0,49}$/;

export interface GithubIngestOptions {
  user: string;
  /** Optional fine-grained token (read-only public access). Sent only to api.github.com. */
  token?: string | null;
  includeForks?: boolean;
  includeArchived?: boolean;
  /** Most recently pushed repositories to import. Default 30. */
  maxRepos?: number;
  /** List pages (100 repos each) to read at most. Default 5. */
  maxPages?: number;
  /** Decoded README bytes kept; longer READMEs are truncated with a warning. Default 64 KiB. */
  maxReadmeBytes?: number;
  /** Plain-text README characters kept in the item. Default 3000. */
  maxReadmeChars?: number;
  /** Requests kept in reserve before details are skipped. Default 0. */
  rateLimitReserve?: number;
  signal?: AbortSignal;
  retry?: Omit<RetryOptions, 'signal'>;
  log?: Logger;
}

interface RepoSummary {
  name: string;
  owner: string;
  description: string;
  topics: string[];
  language: string;
  stars: number;
  pushedAt: string;
  htmlUrl: string | null;
  homepage: string | null;
  fork: boolean;
  archived: boolean;
}

interface RateState {
  remaining: number | null;
  resetAt: Date | null;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function parseRepo(raw: unknown): RepoSummary | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const name = str(r.name);
  if (!REPO_NAME_RE.test(name)) return null;
  const html = safeHttpsUrl(r.html_url);
  const owner = typeof r.owner === 'object' && r.owner !== null ? str((r.owner as Record<string, unknown>).login) : '';
  return {
    name,
    owner,
    // Plain text by API contract, but untrusted: any markup in it is removed like in a README.
    description: cleanLine(inlineText(str(r.description), 300), 300),
    topics: Array.isArray(r.topics)
      ? r.topics.filter((t): t is string => typeof t === 'string').filter((t) => TOPIC_RE.test(t)).slice(0, 20)
      : [],
    language: cleanLine(inlineText(str(r.language), 50), 50),
    stars: typeof r.stargazers_count === 'number' && Number.isFinite(r.stargazers_count) ? Math.max(0, Math.floor(r.stargazers_count)) : 0,
    pushedAt: /^\d{4}-\d{2}-\d{2}T/.test(str(r.pushed_at)) ? str(r.pushed_at) : '',
    htmlUrl: html !== null && new URL(html).hostname === 'github.com' ? html : null,
    homepage: safeHttpsUrl(str(r.homepage).trim() || null),
    fork: r.fork === true,
    archived: r.archived === true || r.disabled === true,
  };
}

/** `{ "TypeScript": 9000, "CSS": 1000 }` -> `TypeScript 90%, CSS 10%` (top 6, at least 1%). */
export function languageShares(raw: unknown): string[] {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return [];
  const entries = Object.entries(raw as Record<string, unknown>)
    .filter((e): e is [string, number] => typeof e[1] === 'number' && Number.isFinite(e[1]) && e[1] > 0)
    .slice(0, 200);
  const total = entries.reduce((sum, [, n]) => sum + n, 0);
  if (total <= 0) return [];
  return entries
    .sort((a, b) => b[1] - a[1])
    .map(([name, n]) => ({ name: cleanLine(name, 50), pct: Math.round((n / total) * 100) }))
    .filter((l) => l.name !== '' && l.pct >= 1)
    .slice(0, 6)
    .map((l) => `${l.name} ${l.pct}%`);
}

/**
 * README API payload -> plain text, or a reason it was not usable. Truncates the base64 *before*
 * decoding so a huge README never costs more than `maxBytes` of work.
 */
export function decodeReadme(
  raw: unknown,
  maxBytes: number,
  maxChars: number,
): { text: string; truncated: boolean } | { error: 'not_text' | 'unsupported' } {
  if (typeof raw !== 'object' || raw === null) return { error: 'unsupported' };
  const r = raw as Record<string, unknown>;
  if (r.encoding !== 'base64' || typeof r.content !== 'string') return { error: 'unsupported' };
  const maxB64 = Math.ceil(maxBytes / 3) * 4;
  let b64 = '';
  // Strip whitespace incrementally: only as much as we keep.
  for (let i = 0; i < r.content.length && b64.length < maxB64; i += 4096) {
    b64 += r.content.slice(i, i + 4096).replace(/\s+/g, '');
  }
  const truncated = b64.length > maxB64 || (typeof r.size === 'number' && r.size > maxBytes);
  b64 = b64.slice(0, maxB64);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return { error: 'not_text' };
  let bytes = Buffer.from(b64, 'base64');
  if (bytes.includes(0)) return { error: 'not_text' };
  if (truncated) {
    // Drop a UTF-8 sequence cut in half by the truncation.
    let end = bytes.length;
    let back = 0;
    while (end > 0 && back < 4 && (bytes[end - 1]! & 0xc0) === 0x80) {
      end -= 1;
      back += 1;
    }
    if (end > 0 && bytes[end - 1]! >= 0xc0) end -= 1;
    bytes = bytes.subarray(0, end);
  }
  let md: string;
  try {
    md = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { error: 'not_text' };
  }
  // Mostly control characters = some binary format that happens to be valid UTF-8.
  // eslint-disable-next-line no-control-regex
  const controls = (md.slice(0, 4096).match(/[\u0000-\u0008\u000e-\u001f\u007f]/g) ?? []).length;
  if (controls > Math.max(8, Math.min(md.length, 4096) * 0.05)) return { error: 'not_text' };
  return { text: markdownToText(md, maxChars), truncated };
}

function readRate(res: HttpResponse<unknown>, state: RateState): void {
  const remaining = Number(res.headers['x-ratelimit-remaining']);
  if (res.headers['x-ratelimit-remaining'] !== undefined && Number.isFinite(remaining)) state.remaining = remaining;
  const reset = Number(res.headers['x-ratelimit-reset']);
  if (res.headers['x-ratelimit-reset'] !== undefined && Number.isFinite(reset) && reset > 0) {
    state.resetAt = new Date(reset * 1000);
  }
}

function isRateLimited(res: HttpResponse<unknown>): boolean {
  if (res.status === 429) return true;
  return res.status === 403 && (res.headers['x-ratelimit-remaining'] === '0' || res.headers['retry-after'] !== undefined);
}

function resetText(state: RateState): string {
  return state.resetAt ? ` (resets at ${state.resetAt.toISOString().slice(11, 16)} UTC)` : '';
}

/** The `rel="next"` URL of a `Link` header, only if it stays on api.github.com over https. */
export function nextPageUrl(link: string | undefined): string | null {
  if (!link) return null;
  for (const part of link.slice(0, 4000).split(',')) {
    const m = /<([^>]+)>\s*;\s*rel="?next"?/.exec(part);
    if (!m) continue;
    const url = safeHttpsUrl(m[1]);
    return url !== null && new URL(url).hostname === 'api.github.com' ? url : null;
  }
  return null;
}

function repoText(repo: RepoSummary, languages: string[], readme: string): string {
  const lines: string[] = [];
  if (repo.description) lines.push(repo.description);
  if (repo.topics.length > 0) lines.push(`Topics: ${repo.topics.join(', ')}`);
  if (languages.length > 0) lines.push(`Languages: ${languages.join(', ')}`);
  else if (repo.language) lines.push(`Language: ${repo.language}`);
  const meta = [`Stars: ${repo.stars}`];
  if (repo.pushedAt) meta.push(`Last push: ${repo.pushedAt.slice(0, 10)}`);
  lines.push(meta.join(' \u00b7 '));
  if (repo.homepage) lines.push(`Homepage: ${repo.homepage}`);
  const head = lines.join('\n');
  if (readme === '') return cleanText(head, MAX_ITEM_TEXT);
  return cleanText(`${head}\n\nREADME:\n${capLength(readme, MAX_ITEM_TEXT - head.length - 10)}`, MAX_ITEM_TEXT);
}

/** Fetches the user's public repositories as `project` candidates with source `github`. */
export async function fetchGithubCandidates(http: HttpClient, options: GithubIngestOptions): Promise<IngestCandidates> {
  const user = options.user;
  if (!GITHUB_USER_RE.test(user)) throw new IngestError('invalid_input', 'Invalid GitHub username');
  const token = options.token?.trim() ?? '';
  if (/[\r\n\0\s]/.test(token)) throw new IngestError('invalid_input', 'Invalid GitHub token');
  const maxRepos = Math.max(1, Math.min(options.maxRepos ?? 30, 200));
  const maxPages = Math.max(1, Math.min(options.maxPages ?? 5, 20));
  const maxReadmeBytes = Math.max(1024, options.maxReadmeBytes ?? 64 * 1024);
  const maxReadmeChars = Math.max(100, Math.min(options.maxReadmeChars ?? 3000, MAX_ITEM_TEXT - 600));
  const reserve = Math.max(0, options.rateLimitReserve ?? 0);
  const signal = options.signal;
  const warnings = new Warnings();
  const rate: RateState = { remaining: null, resetAt: null };
  const headers: Record<string, string> = {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  const get = (url: string) =>
    withRetry(() => http.getJson(url, { headers, ...(signal ? { signal } : {}) }), {
      retries: 2,
      ...options.retry,
      ...(signal ? { signal } : {}),
      // Rate-limit 403/429s are handled below; retry only transient server errors.
      retryOnStatus: (s) => s === 500 || s === 502 || s === 503 || s === 504,
    });

  // 1. Repository list (paginated, most recently pushed first).
  const repos: RepoSummary[] = [];
  let forks = 0;
  let archived = 0;
  let profileRepo = false;
  let url: string | null =
    `${GITHUB_API}/users/${encodeURIComponent(user)}/repos?type=owner&sort=pushed&direction=desc&per_page=100`;
  for (let page = 0; url !== null && page < maxPages && repos.length < maxRepos; page++) {
    let res: HttpResponse<unknown>;
    try {
      res = await get(url);
    } catch (err) {
      if (page === 0) throw fromHttpError(err, 'GitHub');
      warnings.add('GitHub: could not read every page of repositories; the list may be incomplete');
      break;
    }
    readRate(res, rate);
    if (isRateLimited(res)) {
      if (page === 0) throw new IngestError('rate_limited', `GitHub rate limit reached${resetText(rate)}; try again later or add a token`);
      warnings.add(`GitHub rate limit reached${resetText(rate)}; the repository list may be incomplete`);
      break;
    }
    if (res.status === 404 && page === 0) throw new IngestError('not_found', `GitHub user ${user} was not found`);
    if (res.status === 401) throw new IngestError('unauthorized', 'GitHub rejected the token; check or remove it');
    if (res.status !== 200 || !Array.isArray(res.body)) {
      if (page === 0) throw new IngestError('network', `GitHub returned an unexpected response (status ${res.status})`);
      warnings.add(`GitHub returned status ${res.status} for a page of repositories; the list may be incomplete`);
      break;
    }
    for (const raw of res.body.slice(0, 100)) {
      const repo = parseRepo(raw);
      if (repo === null) {
        warnings.add('GitHub: skipped a repository with an unexpected name or shape');
        continue;
      }
      if (repo.fork && !options.includeForks) {
        forks += 1;
        continue;
      }
      if (repo.archived && !options.includeArchived) {
        archived += 1;
        continue;
      }
      // `user/user` holds the GitHub profile README, not a project.
      if (repo.name.toLowerCase() === user.toLowerCase()) {
        profileRepo = true;
        continue;
      }
      if (repos.length < maxRepos) repos.push(repo);
    }
    url = nextPageUrl(res.headers['link']);
  }
  if (forks > 0) warnings.add(`GitHub: skipped ${forks} fork(s)`);
  if (archived > 0) warnings.add(`GitHub: skipped ${archived} archived repositor${archived === 1 ? 'y' : 'ies'}`);
  if (profileRepo) warnings.add(`GitHub: skipped the profile README repository (${user}/${user}); it is not a project`);
  if (url !== null && repos.length >= maxRepos) {
    warnings.add(`GitHub: imported the ${maxRepos} most recently pushed repositories only`);
  }

  // 2. Details per repository, while the rate budget lasts.
  // GitHub logins are case-insensitive: use the canonical spelling so refs stay stable across re-imports.
  const canonical = repos.find((r) => r.owner.toLowerCase() === user.toLowerCase())?.owner;
  const owner = canonical !== undefined && GITHUB_USER_RE.test(canonical) ? canonical : user;
  const items: ContentItem[] = [];
  const usedIds = new Set<string>();
  let detailsSkipped = 0;
  let stopDetails = false;
  for (const [index, repo] of repos.entries()) {
    if (signal?.aborted) throw new IngestError('aborted', 'GitHub: cancelled');
    let languages: string[] = [];
    let readme = '';
    if (!stopDetails && rate.remaining !== null && rate.remaining - reserve < 2) stopDetails = true;
    if (stopDetails) {
      detailsSkipped += 1;
    } else {
      const base = `${GITHUB_API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo.name)}`;
      try {
        const lang = await get(`${base}/languages`);
        readRate(lang, rate);
        if (isRateLimited(lang)) {
          stopDetails = true;
          detailsSkipped += 1;
        } else if (lang.status === 200) {
          languages = languageShares(lang.body);
        }
        if (!stopDetails) {
          const rd = await get(`${base}/readme`);
          readRate(rd, rate);
          if (isRateLimited(rd)) {
            stopDetails = true;
            detailsSkipped += 1;
          } else if (rd.status === 200) {
            const decoded = decodeReadme(rd.body, maxReadmeBytes, maxReadmeChars);
            if ('error' in decoded) {
              warnings.add(`GitHub: the README of ${repo.name} is not readable text; skipped it`);
            } else {
              readme = decoded.text;
              if (decoded.truncated) warnings.add(`GitHub: the README of ${repo.name} is large; only the start was imported`);
            }
          } else if (rd.status !== 404) {
            warnings.add(`GitHub: could not read the README of ${repo.name} (status ${rd.status})`);
          }
        }
      } catch (err) {
        if (isHttpClientError(err, 'ABORTED') || signal?.aborted) throw new IngestError('aborted', 'GitHub: cancelled');
        warnings.add(`GitHub: could not read details of ${repo.name}; imported the summary only`);
        options.log?.warn('github details failed', { error: err });
      }
    }

    let id = `gh-${slug(owner, 39)}-${slug(repo.name, 60) || 'repo'}`;
    for (let n = 2; usedIds.has(id); n++) id = `gh-${slug(owner, 39)}-${slug(repo.name, 60) || 'repo'}-${n}`;
    if (!ContentItemIdSchema.safeParse(id).success) continue;
    usedIds.add(id);
    const parent: ContentItem = {
      id,
      parentId: null,
      section: 'project',
      text: repoText(repo, languages, readme),
      fields: {
        title: cleanLine(repo.name, 300),
        ...(repo.htmlUrl ? { url: repo.htmlUrl } : {}),
        ...(repo.pushedAt ? { endDate: repo.pushedAt.slice(0, 7) } : {}),
      },
      source: { kind: 'github', ref: `${owner}/${repo.name}` },
      locked: false,
      pinned: false,
      order: index,
    };
    items.push(parent);
    // The repository description (else the README's first paragraph) is the rendered summary bullet.
    const bullet = summaryBullet(parent, repo.description || firstParagraph(readme));
    if (bullet !== null) items.push(bullet);
  }
  if (detailsSkipped > 0) {
    warnings.add(
      `GitHub rate limit nearly reached${resetText(rate)}: ${detailsSkipped} repositor${detailsSkipped === 1 ? 'y was' : 'ies were'} imported without languages or README; re-import later or add a token`,
    );
  }
  if (repos.length === 0) warnings.add(`GitHub: no public repositories to import for ${user}`);
  return { source: 'github', items, warnings: warnings.list() };
}
