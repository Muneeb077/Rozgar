/**
 * Screening-question capture before prepare (M3-0a, B2-11; SYSTEM_DESIGN §3.2). `questionsFor(job)`
 * reads the posting's application form from its ATS and returns the normalised questions:
 *
 * | ATS | Request (through the hardened `HttpClient`) |
 * |---|---|
 * | Greenhouse | `GET boards-api.greenhouse.io/v1/boards/{slug}/jobs/{id}?questions=true` |
 * | Ashby | `POST jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobPosting` (read-only query) |
 * | Lever | `GET jobs.lever.co/{slug}/{id}/apply` (public HTML; hidden card templates only) |
 *
 * Only postings on a fillable ATS form (`apply/hosts.ts`) are asked; everything else gets `[]`.
 * `questionsFor` never throws: a failure, timeout, unexpected status or body gives `[]`, and prepare
 * goes on (the questions are then matched at fill time). Nothing about the user is sent: the request
 * carries only the posting's board slug and id.
 */
import type { HttpClient, JobRecord, ScreeningQuestion } from '../../../shared/contracts';
import { applicationFormUrl, detectFillableAts } from '../../apply/hosts';
import type { Logger } from '../../log/logger';
import { ashbyQuestionsRequest, ASHBY_GRAPHQL_URL, parseAshbyQuestions } from './ashby';
import { greenhouseQuestionsUrl, parseGreenhouseQuestions } from './greenhouse';
import { parseLeverQuestions } from './lever';
import { normalizeQuestions, type RawQuestion } from './normalize';

export { normalizeQuestions, isIdentityField, MAX_QUESTIONS, type RawQuestion } from './normalize';
export { parseGreenhouseQuestions, greenhouseQuestionsUrl } from './greenhouse';
export { parseAshbyQuestions, ashbyQuestionsRequest, ASHBY_GRAPHQL_URL } from './ashby';
export { parseLeverQuestions } from './lever';

/**
 * Hosts the question fetchers need beyond `DEFAULT_ALLOWED_HOSTS` (Greenhouse's API host is already
 * there). Exact names; added to the question client only (`questionHttp`), never globally.
 */
export const QUESTION_HOSTS = ['jobs.lever.co', 'jobs.ashbyhq.com'] as const;

/** Per-request timeout (the whole prepare waits for it). */
export const QUESTION_TIMEOUT_MS = 15_000;

const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIGITS = /^\d{1,20}$/;

export interface PostingRef {
  ats: 'greenhouse' | 'lever' | 'ashby';
  slug: string;
  id: string;
}

/** The ATS posting a job's application form belongs to, or null (unsupported host / not one posting). */
export function postingRef(job: Pick<JobRecord, 'url' | 'applyUrl'>): PostingRef | null {
  const form = applicationFormUrl(job.applyUrl ?? job.url);
  const ats = form ? detectFillableAts(form) : null;
  if (!form || !ats) return null;
  const seg = new URL(form).pathname.split('/').filter((s) => s !== '');
  const slug = seg[0] ?? '';
  const id = ats === 'greenhouse' ? (seg[2] ?? '') : (seg[1] ?? '');
  if (!SLUG.test(slug)) return null;
  if (ats === 'greenhouse' ? !DIGITS.test(id) : !UUID.test(id)) return null;
  return { ats, slug, id };
}

/** A client that may also reach `QUESTION_HOSTS` (when the client supports per-client hosts). */
export function questionHttp(http: HttpClient): HttpClient {
  const h = http as HttpClient & { withAllowedHosts?: (hosts: Iterable<string>) => HttpClient };
  return typeof h.withAllowedHosts === 'function' ? h.withAllowedHosts(QUESTION_HOSTS) : http;
}

export interface QuestionFetcherOptions {
  /** Must allow `boards-api.greenhouse.io` and `QUESTION_HOSTS` (see `questionHttp`). */
  http: HttpClient;
  log?: Logger;
  timeoutMs?: number;
}

export type QuestionsFor = (job: Pick<JobRecord, 'id' | 'url' | 'applyUrl'>, signal?: AbortSignal) => Promise<ScreeningQuestion[]>;

export function createQuestionFetcher(opts: QuestionFetcherOptions): QuestionsFor {
  const log = opts.log?.child('sources.questions');
  const timeoutMs = opts.timeoutMs ?? QUESTION_TIMEOUT_MS;

  async function fetchRaw(ref: PostingRef, signal: AbortSignal | undefined): Promise<RawQuestion[] | null> {
    const req = { timeoutMs, ...(signal ? { signal } : {}) };
    let res: { status: number; body: unknown };
    let parse: (body: unknown) => RawQuestion[];
    if (ref.ats === 'greenhouse') {
      res = await opts.http.getJson(greenhouseQuestionsUrl(ref.slug, ref.id), req);
      parse = parseGreenhouseQuestions;
    } else if (ref.ats === 'ashby') {
      res = await opts.http.postJson(ASHBY_GRAPHQL_URL, ashbyQuestionsRequest(ref.slug, ref.id), req);
      parse = parseAshbyQuestions;
    } else {
      const url = `https://jobs.lever.co/${encodeURIComponent(ref.slug)}/${encodeURIComponent(ref.id)}/apply`;
      res = await opts.http.getText(url, { ...req, headers: { accept: 'text/html' } });
      parse = parseLeverQuestions;
    }
    if (res.status !== 200) {
      log?.info('questions not captured', { ats: ref.ats, status: res.status });
      return null;
    }
    return parse(res.body);
  }

  return async (job, signal) => {
    let ref: PostingRef | null;
    try {
      ref = postingRef(job);
    } catch {
      ref = null;
    }
    if (!ref) return [];
    try {
      const raw = await fetchRaw(ref, signal);
      if (raw === null) return [];
      const questions = normalizeQuestions(raw);
      log?.info('questions captured', { jobId: job.id, ats: ref.ats, count: questions.length });
      return questions;
    } catch (err) {
      // Network error, timeout, cancellation, allowlist refusal or size cap: prepare goes on without them.
      log?.warn('questions not captured', { jobId: job.id, ats: ref.ats, error: err instanceof Error ? err.name : 'unknown' });
      return [];
    }
  };
}
