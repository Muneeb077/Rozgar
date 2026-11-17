/**
 * Seams for the M2 exit e2e flow (`tests/e2e/flow.spec.ts`). Bundled by the spec and loaded by the
 * unpackaged app through `ROZGAR_E2E_SEAMS` (src/main/applications/e2e-seams.ts). Nothing here can
 * reach the internet:
 *
 * - HTTP: one `HttpClient` over a fake transport. Job boards / Adzuna answer from recorded and
 *   synthetic fixtures (`tests/fixtures/sources`), Google from the local fake (tests/helpers/
 *   fake-google.ts); any other request is recorded and answered 404. DNS is faked too.
 * - AI: a scripted `MockProvider` for the `mock` provider.
 * - Browser: the real system Chrome/Edge, headless, with every request routed to the local mock ATS
 *   server of the spec (`ROZGAR_E2E_ATS_ORIGIN`) or aborted; host resolution is disabled.
 *
 * `ready()` puts the services, the opened pages and the fakes on `globalThis.__flow` so the spec can
 * play the user (click Submit in the filled form, consent at "Google") through `app.evaluate`.
 */
import { app, utilityProcess } from 'electron';
import JSZip from 'jszip';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { BrowserContext, Page } from 'playwright-core';
import type { E2eSeams } from '../../../src/main/applications/e2e-seams';
import type { LaunchPersistent } from '../../../src/main/apply/browser';
import { MockProvider } from '../../../src/main/llm/mock';
import { createHttpClient } from '../../../src/main/net/http';
import { createTrackerService } from '../../../src/main/tracker';
import { electronUtilityForker } from '../../../src/main/tracker/excel-host';
import { newWorkbook } from '../../../src/main/tracker/workbook';
import type { Transport } from '../../../src/main/net/transport';
import { createFakeGoogle } from '../../helpers/fake-google';
import { PUBLIC_IP, fakeTransport, type FakeReply } from '../../helpers/fake-transport';
import { GOOD_COVER_LETTER, GOOD_TAILOR } from '../../helpers/tailoring-fixtures';

/** A synthetic Adzuna posting with no email: prepare-only (the link opens in the user's browser). */
export const PREPARE_ONLY_POSTING = {
  id: '4901239901',
  title: 'QA Analyst',
  description: 'Contoso Testing is hiring a QA Analyst in Toronto to test web applications with Playwright and TypeScript.',
  redirect_url: 'https://www.adzuna.ca/land/ad/4901239901?se=zzz999&utm_medium=api',
  created: '2026-11-01T10:00:00Z',
  location: { display_name: 'Toronto, Ontario', area: ['Canada', 'Ontario', 'Toronto'] },
  company: { display_name: 'Contoso Testing' },
  category: { label: 'IT Jobs', tag: 'it-jobs' },
  contract_time: 'full_time',
  __CLASS__: 'Adzuna::API::Response::Job',
};

const json = (body: unknown, headers: Record<string, string> = {}): FakeReply => ({
  status: 200,
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
});

export function createSeams(): E2eSeams {
  const fixtures = process.env['ROZGAR_E2E_FIXTURES'];
  const atsOrigin = process.env['ROZGAR_E2E_ATS_ORIGIN'];
  if (!fixtures || !atsOrigin) throw new Error('flow seams: ROZGAR_E2E_FIXTURES / ROZGAR_E2E_ATS_ORIGIN missing');
  const source = (name: string) => JSON.parse(readFileSync(join(fixtures, 'sources', name), 'utf8')) as Record<string, unknown>;

  const google = createFakeGoogle({ email: 'jordan.testperson@example.com' });
  const unknown: string[] = [];
  const board = (file: string) => () => json(source(`recorded/${file}`));
  const boards = fakeTransport({
    'boards-api.greenhouse.io/v1/boards/hootsuite/jobs': board('greenhouse-hootsuite.json'),
    'boards-api.greenhouse.io/v1/boards/geotab/jobs': board('greenhouse-geotab.json'),
    'boards-api.greenhouse.io/v1/boards/ada18/jobs': board('greenhouse-ada18.json'),
    'boards-api.greenhouse.io/v1/boards/thinkific/jobs': json({ jobs: [], meta: { total: 0 } }),
    'api.adzuna.com/v1/api/jobs/ca/search/1': () => {
      const page = source('synthetic/adzuna-page1.json');
      return json({ ...page, count: 3, results: [...(page['results'] as unknown[]), PREPARE_ONLY_POSTING] });
    },
  });
  const transport: Transport = (req) => {
    const host = req.url.hostname;
    if (host.endsWith('google.com') || host.endsWith('googleapis.com')) return google.transport(req);
    const key = `${host}${req.url.pathname}`;
    // Adzuna pages after the first are empty.
    if (/^api\.adzuna\.com\/v1\/api\/jobs\/ca\/search\/\d+$/.test(key) && !key.endsWith('/search/1')) return fakeTransport({ [key]: json({ count: 3, results: [] }) }).transport(req);
    if (!/^(boards-api\.greenhouse\.io|api\.adzuna\.com)$/.test(host)) unknown.push(`${req.method} ${key}`);
    return boards.transport(req);
  };
  const http = createHttpClient({
    version: '0.0.0-e2e',
    transport,
    resolver: () => Promise.resolve([{ address: PUBLIC_IP, family: 4 as const }]),
  });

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
        // Even a request that escaped the route could not resolve a host.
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
      (globalThis as Record<string, unknown>)['__flow'] = { services, google, mock, pages, blocked, unknown, bombs: () => bombs(join(fixtures, '..', '..')) };
    },
  };
}

const MAX = Number.MAX_SAFE_INTEGER;

/**
 * B2-02 in real Electron: a merge bomb with the zip guard switched off reaches ExcelJS in the tracker
 * utility process, which dies of its memory limit; main survives and the next request works.
 */
async function bombs(appRoot: string): Promise<Record<string, unknown>> {
  const dir = join(app.getPath('userData'), 'bomb-tracker');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(dir, { recursive: true });
  const excelWorker = {
    entry: pathToFileURL(join(appRoot, 'out', 'main', 'tracker-worker.js')),
    memoryMb: 192,
    timeoutMs: 30_000,
    fork: electronUtilityForker({ utilityProcess: { fork: (m, a, o) => utilityProcess.fork(m, a, o) }, getAppMetrics: () => app.getAppMetrics() }),
  };
  const loose = createTrackerService({
    getFolder: () => dir,
    excelWorker,
    zipLimits: { maxEntries: 60_000, maxTotalBytes: MAX, maxRatio: MAX, ratioMinBytes: MAX, maxRows: MAX, maxCells: MAX, maxColumns: 16_384, maxMerges: MAX, maxSharedStrings: MAX },
  });
  const zip = await JSZip.loadAsync(Buffer.from(await newWorkbook(new Date()).xlsx.writeBuffer()));
  const xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
  zip.file('xl/worksheets/sheet1.xml', xml.replace('</sheetData>', '</sheetData><mergeCells count="1"><mergeCell ref="A1:XFD1048576"/></mergeCells>'));
  writeFileSync(join(dir, 'Tracker.xlsx'), await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  const t0 = Date.now();
  const bomb = await loose.readStatuses();
  const ms = Date.now() - t0;
  writeFileSync(join(dir, 'Tracker.xlsx'), Buffer.from(await newWorkbook(new Date()).xlsx.writeBuffer()));
  const after = await loose.readStatuses();
  return { bomb: bomb.ok ? 'ok' : bomb.reason, ms, after: after.ok, mainRssMb: Math.round(process.memoryUsage.rss() / 1e6) };
}
