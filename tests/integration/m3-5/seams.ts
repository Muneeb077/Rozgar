/**
 * Seams for the M3-5 end-to-end specs (`tests/e2e/m3-5-*.spec.ts`). Bundled by the spec and loaded by
 * the unpackaged app through `ROZGAR_E2E_SEAMS`. Same shape as the M2 flow seams
 * (`tests/integration/m2/e2e-seams.ts`) plus **screening questions**: the Greenhouse question API of
 * the Geotab posting answers from `tests/fixtures/questions` (the gap noted after M3-0a / M3-2), so
 * prepare captures real questions and fill meets them on the mock form.
 *
 * Nothing here can reach the internet: HTTP is a fake transport (job boards, Adzuna and the question
 * API from fixtures, Google from the local fake; anything else is recorded in `unknown` and answered
 * 404), DNS is faked, AI is a scripted `MockProvider`, and the Rozgar browser is routed to the spec's
 * local mock ATS server (every other request aborted).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import type { E2eSeams } from '../../../src/main/applications/e2e-seams';
import type { LaunchPersistent } from '../../../src/main/apply/browser';
import { MockProvider } from '../../../src/main/llm/mock';
import { createHttpClient } from '../../../src/main/net/http';
import type { Transport } from '../../../src/main/net/transport';
import { createFakeGoogle } from '../../helpers/fake-google';
import { PUBLIC_IP, fakeTransport, type FakeReply } from '../../helpers/fake-transport';
import { GOOD_COVER_LETTER, GOOD_TAILOR } from '../../helpers/tailoring-fixtures';
import { PREPARE_ONLY_POSTING } from '../m2/e2e-seams';

export { PREPARE_ONLY_POSTING };

/** The posting whose form questions are captured before prepare. */
export const QUESTIONS_POSTING = 'https://job-boards.greenhouse.io/geotab/jobs/5422219008';

const json = (body: unknown): FakeReply => ({ status: 200, headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });

export function createSeams(): E2eSeams {
  const fixtures = process.env['ROZGAR_E2E_FIXTURES'];
  const atsOrigin = process.env['ROZGAR_E2E_ATS_ORIGIN'];
  if (!fixtures || !atsOrigin) throw new Error('m3-5 seams: ROZGAR_E2E_FIXTURES / ROZGAR_E2E_ATS_ORIGIN missing');
  const source = (name: string) => JSON.parse(readFileSync(join(fixtures, 'sources', name), 'utf8')) as Record<string, unknown>;
  const questions = (name: string) => readFileSync(join(fixtures, 'questions', name), 'utf8');

  const google = createFakeGoogle({ email: 'jordan.testperson@example.com' });
  const unknown: string[] = [];
  const questionRequests: string[] = [];
  const board = (file: string) => () => json(source(`recorded/${file}`));
  const known = fakeTransport({
    'boards-api.greenhouse.io/v1/boards/hootsuite/jobs': board('greenhouse-hootsuite.json'),
    'boards-api.greenhouse.io/v1/boards/geotab/jobs': board('greenhouse-geotab.json'),
    'boards-api.greenhouse.io/v1/boards/ada18/jobs': board('greenhouse-ada18.json'),
    'boards-api.greenhouse.io/v1/boards/thinkific/jobs': json({ jobs: [], meta: { total: 0 } }),
    // M3-5: the Geotab posting's form questions (`?questions=true`).
    'boards-api.greenhouse.io/v1/boards/geotab/jobs/5422219008': (req) => {
      questionRequests.push(`${req.method} ${req.url.pathname}${req.url.search}`);
      return json(questions('greenhouse-geotab-5422219008.json'));
    },
    'api.adzuna.com/v1/api/jobs/ca/search/1': () => {
      const page = source('synthetic/adzuna-page1.json');
      return json({ ...page, count: 3, results: [...(page['results'] as unknown[]), PREPARE_ONLY_POSTING] });
    },
  });
  const transport: Transport = (req) => {
    const host = req.url.hostname;
    if (host.endsWith('google.com') || host.endsWith('googleapis.com')) return google.transport(req);
    const key = `${host}${req.url.pathname}`;
    if (/^api\.adzuna\.com\/v1\/api\/jobs\/ca\/search\/\d+$/.test(key) && !key.endsWith('/search/1')) return fakeTransport({ [key]: json({ count: 3, results: [] }) }).transport(req);
    // Question requests for other postings are allowed misses (the app then matches on the form).
    const questionApi = /^boards-api\.greenhouse\.io\/v1\/boards\/[^/]+\/jobs\/\d+$/.test(key);
    if (!questionApi && !/^(boards-api\.greenhouse\.io|api\.adzuna\.com)$/.test(host)) unknown.push(`${req.method} ${key}`);
    return known.transport(req);
  };
  const http = createHttpClient({ version: '0.0.0-e2e', transport, resolver: () => Promise.resolve([{ address: PUBLIC_IP, family: 4 as const }]) });

  const mock = new MockProvider(
    {
      score: { requiredSkills: ['TypeScript', 'React', 'Node.js', 'PostgreSQL', 'CI/CD', 'GitLab CI', 'Playwright'], niceToHaveSkills: ['Kubernetes', 'Redis', 'Go'] },
      tailor: GOOD_TAILOR,
      cover_letter: GOOD_COVER_LETTER,
      answer: { answers: [] },
    },
    { model: 'mock-e2e' },
  );

  const pages: Page[] = [];
  const blocked: string[] = [];
  const wrapBrowserLaunch = (launch: LaunchPersistent): LaunchPersistent =>
    async (dir, options) => {
      const ctx: BrowserContext = await launch(dir, {
        ...options,
        headless: !process.env['ROZGAR_E2E_HEADED'],
        args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'],
      } as unknown as typeof options);
      await ctx.route('**/*', async (route) => {
        const u = new URL(route.request().url());
        if (u.protocol === 'https:' && /^(job-boards|boards)\.greenhouse\.io$|^jobs\.lever\.co$|^jobs\.ashbyhq\.com$/.test(u.hostname)) {
          const response = await route.fetch({ url: `${atsOrigin}/${u.hostname}${u.pathname}${u.search}`, maxRedirects: 0 });
          await route.fulfill({ response });
          return;
        }
        blocked.push(u.toString());
        await route.abort('blockedbyclient');
      });
      ctx.on('page', (p) => pages.push(p));
      for (const p of ctx.pages()) pages.push(p);
      return ctx;
    };

  return {
    http,
    llmProviders: { mock },
    wrapBrowserLaunch,
    confirmation: { pollMs: 200 },
    ready(services) {
      (globalThis as Record<string, unknown>)['__flow'] = { services, google, mock, pages, blocked, unknown, questionRequests };
    },
  };
}
