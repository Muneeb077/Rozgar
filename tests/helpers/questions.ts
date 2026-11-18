/**
 * M3-0a test setup: the recorded question fixtures (tests/fixtures/questions) served through the real
 * hardened `HttpClient` over a fake transport. Never the real internet.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HttpClient } from '../../src/shared/contracts';
import { createHttpClient } from '../../src/main/net/http';
import type { TransportRequest } from '../../src/main/net/transport';
import { questionHttp } from '../../src/main/sources/questions';
import { fakeTransport, PUBLIC_IP, type FakeReply, type FakeRoute } from './fake-transport';

const dir = join(__dirname, '..', 'fixtures', 'questions');
export const questionFixture = (file: string): string => readFileSync(join(dir, file), 'utf8');

/** Posting URLs of the fixtures (what a stored job's `url` / `applyUrl` would be). */
export const POSTINGS = {
  hootsuite: 'https://job-boards.greenhouse.io/hootsuite/jobs/8359647',
  geotab: 'https://job-boards.greenhouse.io/geotab/jobs/5422219008',
  wealthsimple: 'https://jobs.ashbyhq.com/wealthsimple/a3468f20-38fb-45cd-9ec7-2937b00d9815',
  pointclickcare: 'https://jobs.lever.co/pointclickcare/e56d6df3-16fb-4652-9d97-c6140700d2e0',
  fullscript: 'https://jobs.lever.co/fullscript/c32dd9de-93e1-446b-9d6d-8721910ecd36',
} as const;

const json = (body: string): FakeReply => ({ status: 200, headers: { 'content-type': 'application/json' }, body });
const html = (body: string): FakeReply => ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body });

/** The Ashby route answers only the exact read-only query for a known posting. */
function ashbyRoute(req: TransportRequest): FakeReply {
  if (req.method !== 'POST' || req.url.search !== '?op=ApiJobPosting') return { status: 400 };
  const body = JSON.parse(req.body?.toString('utf8') ?? 'null') as { variables?: { organizationHostedJobsPageName?: string; jobPostingId?: string } };
  if (body.variables?.organizationHostedJobsPageName === 'wealthsimple' && body.variables.jobPostingId === 'a3468f20-38fb-45cd-9ec7-2937b00d9815') {
    return json(questionFixture('ashby-wealthsimple-a3468f20.json'));
  }
  return json('{"data":{"jobPosting":null}}');
}

export const QUESTION_ROUTES: Record<string, FakeRoute | FakeReply> = {
  'boards-api.greenhouse.io/v1/boards/hootsuite/jobs/8359647': () => json(questionFixture('greenhouse-hootsuite-8359647.json')),
  'boards-api.greenhouse.io/v1/boards/geotab/jobs/5422219008': () => json(questionFixture('greenhouse-geotab-5422219008.json')),
  'jobs.ashbyhq.com/api/non-user-graphql': ashbyRoute,
  'jobs.lever.co/pointclickcare/e56d6df3-16fb-4652-9d97-c6140700d2e0/apply': () => html(questionFixture('lever-pointclickcare-e56d6df3.html')),
  'jobs.lever.co/fullscript/c32dd9de-93e1-446b-9d6d-8721910ecd36/apply': () => html(questionFixture('lever-fullscript-c32dd9de.html')),
};

/**
 * The real `HttpClient` (allowlist, public-address check, size caps) over a fake transport, widened
 * with `questionHttp` exactly like `src/main/index.ts`. `requests` records every request that left.
 */
export function questionClient(routes: Record<string, FakeRoute | FakeReply> = QUESTION_ROUTES, opts: { widen?: boolean } = {}): { http: HttpClient; requests: TransportRequest[] } {
  const fake = fakeTransport(routes);
  const base = createHttpClient({ version: '0.0.0-test', transport: fake.transport, resolver: () => Promise.resolve([{ address: PUBLIC_IP, family: 4 as const }]) });
  return { http: opts.widen === false ? base : questionHttp(base), requests: fake.requests };
}
