/**
 * Seams for `tests/e2e/m3-3-content-profile.spec.ts`. Bundled by the spec and loaded by the unpackaged
 * app through `ROZGAR_E2E_SEAMS`. The only HTTP the app gets is a fake transport that answers the
 * GitHub API and one portfolio host from `tests/fixtures/ingest`; DNS is faked. Anything else is
 * recorded (`globalThis.__ingest.unknown`) and answered 404. Nothing can reach the internet.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { E2eSeams } from '../../../src/main/applications/e2e-seams';
import { createHttpClient } from '../../../src/main/net/http';
import type { Transport } from '../../../src/main/net/transport';
import { fakeResolver, fakeTransport, PUBLIC_IP, type FakeReply } from '../../helpers/fake-transport';

export const PORTFOLIO_HOST = 'portfolio.example.com';

export function createSeams(): E2eSeams {
  const fixtures = process.env['ROZGAR_E2E_FIXTURES'];
  if (!fixtures) throw new Error('m3-3 seams: ROZGAR_E2E_FIXTURES missing');
  const file = (p: string) => readFileSync(join(fixtures, 'ingest', p), 'utf8');
  const json = (body: string): FakeReply => ({ status: 200, headers: { 'content-type': 'application/json' }, body });
  const html = (body: string): FakeReply => ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body });

  const known = fakeTransport({
    'api.github.com/users/octocat/repos': () => json(file('github/repos-octocat-page1.json')),
    'api.github.com/repos/octocat/Spoon-Knife/readme': () => json(file('github/readme-spoon-knife.json')),
    [`${PORTFOLIO_HOST}/robots.txt`]: { status: 404 },
    [`${PORTFOLIO_HOST}/`]: () => html(file('portfolio/index.html')),
    [`${PORTFOLIO_HOST}/projects/weather.html`]: () => html(file('portfolio/weather.html')),
  });
  const unknown: string[] = [];
  const transport: Transport = (req) => {
    const host = req.url.hostname;
    const path = req.url.pathname;
    // Per-repo extras the importer may ask for (languages, other READMEs) are allowed misses.
    if (!(host === 'api.github.com' && /^\/(users\/octocat\/repos|repos\/octocat\/)/.test(path)) && host !== PORTFOLIO_HOST) unknown.push(`${req.method} ${host}${path}`);
    return known.transport(req);
  };
  const http = createHttpClient({
    version: '0.0.0-e2e',
    transport,
    resolver: fakeResolver({ 'api.github.com': PUBLIC_IP, [PORTFOLIO_HOST]: '93.184.216.34' }),
  });
  return {
    http,
    ready(services) {
      (globalThis as Record<string, unknown>)['__ingest'] = { services, unknown, requests: known.requests };
    },
  };
}
