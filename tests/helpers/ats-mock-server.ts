/**
 * Local server for the recorded ATS forms (tests/fixtures/ats). The browser keeps the real ATS URLs
 * (`https://job-boards.greenhouse.io/...`), so host checks run as in production; a context route
 * forwards those requests to this 127.0.0.1 server and aborts every other request, so nothing ever
 * reaches the internet. Records submit-button clicks (from ats-mock.js) and form POSTs.
 */
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { BrowserContext } from 'playwright-core';

export const ATS_FIXTURES = join(import.meta.dirname, '..', 'fixtures', 'ats');

export interface MockEvent {
  type: string;
  ats: string;
  path: string;
  detail: string;
}

export interface MockPost {
  host: string;
  path: string;
  bytes: number;
}

/** `host + path` (no query) → fixture file name, or a function returning HTML. */
export type MockPages = Record<string, string | (() => string)>;

export const POSTINGS = {
  greenhouseHootsuite: 'https://job-boards.greenhouse.io/hootsuite/jobs/8221711',
  greenhouseGeotab: 'https://job-boards.greenhouse.io/geotab/jobs/5302554008',
  leverPointClickCare: 'https://jobs.lever.co/pointclickcare/ccdecc93-aef2-4b2b-a981-6843f3c16221',
  leverFullscript: 'https://jobs.lever.co/fullscript/c32dd9de-93e1-446b-9d6d-8721910ecd36',
  ashbyWealthsimple: 'https://jobs.ashbyhq.com/wealthsimple/a3468f20-38fb-45cd-9ec7-2937b00d9815',
  ashbyCohere: 'https://jobs.ashbyhq.com/cohere/7133d205-5421-4336-a8e2-6037b5f55073',
} as const;

const strip = (u: string) => u.replace(/^https:\/\//, '');

/** The default page map: each recorded form at its real path, plus the confirmation pages. */
export function defaultPages(): MockPages {
  const p = POSTINGS;
  return {
    [strip(p.greenhouseHootsuite)]: 'greenhouse-hootsuite.html',
    [`${strip(p.greenhouseHootsuite)}/confirmation`]: 'greenhouse-confirmation.html',
    [strip(p.greenhouseGeotab)]: 'greenhouse-geotab.html',
    [`${strip(p.greenhouseGeotab)}/confirmation`]: 'greenhouse-confirmation.html',
    [`${strip(p.leverPointClickCare)}/apply`]: 'lever-pointclickcare.html',
    [`${strip(p.leverPointClickCare)}/thanks`]: 'lever-thanks.html',
    [`${strip(p.leverFullscript)}/apply`]: 'lever-fullscript.html',
    [`${strip(p.leverFullscript)}/thanks`]: 'lever-thanks.html',
    [`${strip(p.ashbyWealthsimple)}/application`]: 'ashby-wealthsimple.html',
    [`${strip(p.ashbyCohere)}/application`]: 'ashby-cohere.html',
  };
}

const ROUTED_HOSTS = new Set(['job-boards.greenhouse.io', 'boards.greenhouse.io', 'jobs.lever.co', 'jobs.ashbyhq.com']);

export interface AtsMockServer {
  origin: string;
  events: MockEvent[];
  posts: MockPost[];
  /** Requests the route refused (anything not on a mocked ATS host). */
  blocked: string[];
  pages: MockPages;
  submitClicks(): MockEvent[];
  installRoutes(context: BrowserContext): Promise<void>;
  close(): Promise<void>;
}

async function body(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

export async function startAtsMockServer(pages: MockPages = defaultPages()): Promise<AtsMockServer> {
  const events: MockEvent[] = [];
  const posts: MockPost[] = [];
  const blocked: string[] = [];
  const shim = readFileSync(join(ATS_FIXTURES, 'ats-mock.js'), 'utf8');

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const [, host = '', ...rest] = url.pathname.split('/');
    const path = `/${rest.join('/')}`;
    const send = (status: number, type: string, data: string, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', ...headers });
      res.end(data);
    };
    if (path === '/__mock/ats-mock.js') return send(200, 'text/javascript', shim);
    if (path === '/__mock/event' && req.method === 'POST') {
      try {
        events.push(JSON.parse((await body(req)).toString('utf8')) as MockEvent);
      } catch {
        /* ignore malformed */
      }
      return send(204, 'text/plain', '');
    }
    const page = pages[`${host}${path}`];
    if (req.method === 'POST' && page !== undefined) {
      posts.push({ host, path, bytes: (await body(req)).length });
      if (host.endsWith('greenhouse.io')) return send(303, 'text/plain', '', { location: `https://${host}${path}/confirmation` });
      if (host === 'jobs.lever.co') return send(303, 'text/plain', '', { location: `https://${host}${path.replace(/\/apply$/, '/thanks')}` });
      return send(200, 'application/json', '{}');
    }
    if (req.method === 'GET' && page !== undefined) {
      const html = typeof page === 'function' ? page() : readFileSync(join(ATS_FIXTURES, page), 'utf8');
      return send(200, 'text/html; charset=utf-8', html);
    }
    return send(404, 'text/plain', 'not found');
  };

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    origin,
    events,
    posts,
    blocked,
    pages,
    submitClicks: () => events.filter((e) => e.type === 'submit-click' || e.type === 'submit-event'),
    async installRoutes(context) {
      await context.route('**/*', async (route) => {
        const u = new URL(route.request().url());
        if (u.protocol === 'https:' && ROUTED_HOSTS.has(u.hostname)) {
          const response = await route.fetch({ url: `${origin}/${u.hostname}${u.pathname}${u.search}`, maxRedirects: 0 });
          await route.fulfill({ response });
          return;
        }
        blocked.push(u.toString());
        await route.abort('blockedbyclient');
      });
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
