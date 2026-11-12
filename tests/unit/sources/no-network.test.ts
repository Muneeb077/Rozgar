import dns from 'node:dns';
import { readdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAdzunaSource,
  createAshbySource,
  createGreenhouseSource,
  createJobBankCompanySource,
  createJoobleSource,
  createLeverSource,
} from '../../../src/main/sources';
import { FakeHttpClient, fixtureJson, fixtureText, makeCtx, respond, routes } from './helpers';

/**
 * Acceptance: "No network access in tests (a test asserts the fake is the only transport)".
 * Every real transport is trapped; all adapters run end to end; only the fake may have seen requests.
 */

const SRC_DIRS = ['../../../src/main/sources/', '../../../src/main/pipeline/'].map((d) => fileURLToPath(new URL(d, import.meta.url)));

describe('adapters use only the injected HttpClient', () => {
  const trapped: string[] = [];
  const trap = (name: string) => () => {
    trapped.push(name);
    throw new Error(`real network transport used: ${name}`);
  };

  beforeEach(() => {
    trapped.length = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(trap('fetch'));
    vi.spyOn(http, 'request').mockImplementation(trap('http.request'));
    vi.spyOn(http, 'get').mockImplementation(trap('http.get'));
    vi.spyOn(https, 'request').mockImplementation(trap('https.request'));
    vi.spyOn(https, 'get').mockImplementation(trap('https.get'));
    vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(trap('net.Socket.connect'));
    vi.spyOn(tls, 'connect').mockImplementation(trap('tls.connect'));
    vi.spyOn(dns, 'lookup').mockImplementation(trap('dns.lookup'));
  });
  afterEach(() => vi.restoreAllMocks());

  it('every adapter fetches through the fake and nothing else', async () => {
    const fake = new FakeHttpClient(
      routes([
        ['boards-api.greenhouse.io', respond(fixtureJson('recorded/greenhouse-ada18.json'))],
        ['api.lever.co', respond(fixtureJson('recorded/lever-waveapps.json'))],
        ['api.ashbyhq.com', respond(fixtureJson('recorded/ashby-1password.json'))],
        ['api.adzuna.com', respond(fixtureJson('synthetic/adzuna-page2.json'))],
        ['jooble.org', respond(fixtureJson('synthetic/jooble-page2.json'))],
        ['open.canada.ca', respond(fixtureText('synthetic/jobbank-sample.csv'))],
      ]),
    );
    const ctx = makeCtx(fake);
    const sources = [
      createGreenhouseSource({ slugs: ['ada18'] }),
      createLeverSource({ slugs: ['waveapps'] }),
      createAshbySource({ slugs: ['1password'] }),
      createAdzunaSource({ appId: 'id123', appKey: 'key123456', searches: [{ what: 'x' }] }),
      createJoobleSource({ apiKey: 'aaaaaaaa-bbbb', searches: [{ keywords: 'x' }] }),
    ];
    let normalized = 0;
    for (const s of sources) {
      const report = await s.fetchWithReport(ctx);
      expect(report.errors).toEqual([]);
      normalized += report.jobs.map((r) => s.normalize(r)).filter(Boolean).length;
    }
    const companies = await createJobBankCompanySource({ csvUrl: 'https://open.canada.ca/data/x.csv' }).fetchCompanies(ctx);

    expect(normalized).toBeGreaterThan(5);
    expect(companies.length).toBeGreaterThan(0);
    expect(new Set(fake.requests.map((r) => new URL(r.url).hostname))).toEqual(
      new Set(['boards-api.greenhouse.io', 'api.lever.co', 'api.ashbyhq.com', 'api.adzuna.com', 'jooble.org', 'open.canada.ca']),
    );
    expect(trapped).toEqual([]);
  });

  it('the traps work (sanity check)', () => {
    expect(() => fetch('https://example.com')).toThrow('real network transport used');
    expect(() => https.get('https://example.com')).toThrow('real network transport used');
    expect(() => new net.Socket().connect(443, 'example.com')).toThrow('real network transport used');
    expect(trapped).toEqual(['fetch', 'https.get', 'net.Socket.connect']);
  });

  it('source and pipeline code imports no network module and never calls fetch', () => {
    const files = SRC_DIRS.flatMap((dir) => readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => dir + f));
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      const code = readFileSync(file, 'utf8');
      const imports = [...code.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1] ?? '');
      for (const spec of imports) {
        expect(spec, `${file} imports ${spec}`).toMatch(/^(\.{1,2}\/|zod$|node:crypto$)/);
      }
      expect(code, file).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|WebSocket|require\(/);
    }
  });
});
