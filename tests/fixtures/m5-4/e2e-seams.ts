/**
 * Seams for the M5-4 watchlist e2e spec (`tests/e2e/m5-4-watchlist.spec.ts`), bundled by the spec and
 * loaded by the unpackaged app through `ROZGAR_E2E_SEAMS`. Nothing reaches the internet: the app's
 * real hardened `HttpClient` runs over a fake transport and a fake resolver. The careers page body is
 * read, at request time, from the file named by `ROZGAR_E2E_M5_4_PAGE`, so the spec can change the
 * page between two `watchlist.checkNow` runs (the first run is only the baseline). Every other URL,
 * robots.txt included, answers 404.
 */
import { readFileSync } from 'node:fs';
import type { E2eSeams } from '../../../src/main/applications/e2e-seams';
import { createHttpClient } from '../../../src/main/net/http';
import { fakeTransport, PUBLIC_IP } from '../../helpers/fake-transport';

/** The synthetic careers page the spec imports (host + path, as `fakeTransport` routes). */
export const CAREERS_ROUTE = 'careers.pageco.example.com/jobs';

export function createSeams(): E2eSeams {
  const pageFile = process.env['ROZGAR_E2E_M5_4_PAGE'];
  if (!pageFile) throw new Error('m5-4 seams: ROZGAR_E2E_M5_4_PAGE missing');
  const { transport } = fakeTransport({
    [CAREERS_ROUTE]: () => ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: readFileSync(pageFile, 'utf8') }),
  });
  const http = createHttpClient({
    version: '0.0.0-e2e',
    transport,
    resolver: () => Promise.resolve([{ address: PUBLIC_IP, family: 4 as const }]),
  });
  return { http };
}
