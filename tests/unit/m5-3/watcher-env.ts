/**
 * Test environment for the M5-3 watcher: a real encrypted DB, the real repositories and store, a
 * fake clock whose `sleep` only advances time, and a mock `HttpClient` that serves synthetic pages
 * (no network). The mock records every request and every per-request host allowance.
 */
import { defaultSettings, type HttpClient, type HttpRequestOptions, type HttpResponse, type Settings } from '../../../src/shared/contracts';
import { HttpClientError } from '../../../src/main/net/errors';
import { createDiscoveryRepos, createWatchlistRepos, type DiscoveryRepos, type WatchlistRepos } from '../../../src/main/repos';
import { createWatcherService, type WatcherDeps, type WatcherLimits, type WatcherService } from '../../../src/main/watcher/service';
import { createWatcherStore, type WatcherStore } from '../../../src/main/watcher/store';
import { openTestDb, type TestDb } from '../../helpers/discovery-db';

export type Reply = Partial<HttpResponse<string>> | (() => Partial<HttpResponse<string>> | Promise<Partial<HttpResponse<string>>>) | Error;

export interface MockRequest {
  url: string;
  headers: Record<string, string>;
  /** Hosts the client used for this request allowed (null: the base client). */
  allowed: string[] | null;
  at: number;
}

/** Serves `routes[url]` (exact URL, query included). Unknown URLs: 404. robots.txt: 404 unless routed. */
export class MockPages {
  readonly requests: MockRequest[] = [];
  readonly routes = new Map<string, Reply>();
  constructor(private readonly clock: () => number) {}

  set(url: string, reply: Reply): this {
    this.routes.set(url, reply);
    return this;
  }

  html(url: string, body: string, headers: Record<string, string> = {}): this {
    return this.set(url, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', ...headers }, body });
  }

  client(allowed: string[] | null = null): HttpClient & { withAllowedHosts(hosts: Iterable<string>): HttpClient } {
    const call = async (url: string, options?: HttpRequestOptions): Promise<HttpResponse<string>> => {
      this.requests.push({ url, headers: { ...options?.headers }, allowed, at: this.clock() });
      const host = new URL(url).hostname;
      if (allowed !== null && !allowed.includes(host)) throw new HttpClientError('BLOCKED_HOST', `Host ${host} is not on the allowlist`, host);
      const reply = this.routes.get(url);
      if (reply instanceof Error) throw reply;
      const r = typeof reply === 'function' ? await reply() : reply;
      return { status: r?.status ?? 404, headers: r?.headers ?? {}, body: r?.body ?? '' };
    };
    const unexpected = () => Promise.reject(new Error('the watcher only uses getText'));
    return {
      getText: call,
      getJson: unexpected,
      postJson: unexpected,
      postForm: unexpected,
      withAllowedHosts: (hosts) => this.client([...(allowed ?? []), ...hosts]),
    };
  }

  pageRequests(): MockRequest[] {
    return this.requests.filter((r) => !r.url.endsWith('/robots.txt'));
  }
}

export interface WatcherEnv {
  t: TestDb;
  repos: DiscoveryRepos;
  watch: WatchlistRepos;
  store: WatcherStore;
  pages: MockPages;
  settings: Settings;
  notices: Array<{ id: string; message: string }>;
  resolved: string[];
  now(): Date;
  advance(ms: number): void;
  watcher(overrides?: Partial<WatcherDeps> & { limits?: Partial<WatcherLimits> }): WatcherService;
  addPage(name: string, url: string, extra?: { enabled?: boolean; watchMode?: 'page' | 'board'; archived?: boolean; boardSlug?: string; atsType?: 'other' | 'greenhouse' }): number;
  cleanup(): void;
}

export const START = Date.parse('2026-12-08T12:00:00.000Z');

export async function watcherEnv(): Promise<WatcherEnv> {
  const t = await openTestDb('rozgar-m53-');
  const repos = createDiscoveryRepos(t.db.orm);
  const watch = createWatchlistRepos(t.db.orm);
  const store = createWatcherStore(t.db.orm);
  let clock = START;
  const pages = new MockPages(() => clock);
  const settings = defaultSettings();
  const notices: Array<{ id: string; message: string }> = [];
  const resolved: string[] = [];
  return {
    t,
    repos,
    watch,
    store,
    pages,
    settings,
    notices,
    resolved,
    now: () => new Date(clock),
    advance(ms) {
      clock += ms;
    },
    watcher(overrides = {}) {
      return createWatcherService({
        store,
        repos: watch,
        http: pages.client(),
        settings: { get: () => settings },
        notices: { raise: (id, _kind, message) => notices.push({ id, message }), resolve: (p) => resolved.push(p) },
        now: () => new Date(clock),
        // Waiting only moves the fake clock.
        sleep: async (ms) => {
          clock += Math.max(0, ms);
          await Promise.resolve();
        },
        ...overrides,
      });
    },
    addPage(name, url, extra = {}) {
      const id = repos.companies.insertWatched({
        name,
        atsType: extra.atsType ?? 'other',
        watchMode: extra.watchMode ?? 'page',
        discoveredVia: 'import',
        careersUrl: url,
        enabled: extra.enabled ?? true,
        ...(extra.boardSlug ? { boardSlug: extra.boardSlug } : {}),
      });
      if (id === null) throw new Error(`company not inserted: ${name}`);
      if (extra.archived) repos.companies.archive([id], new Date(clock).toISOString());
      return id;
    },
    cleanup: () => t.cleanup(),
  };
}

/** A careers page with the given job lines and enough other lines not to look like a JS shell. */
export function careersHtml(jobs: readonly string[], extra: readonly string[] = []): string {
  const filler = Array.from({ length: 14 }, (_, i) => `<p>Benefit number ${i + 1} for our people</p>`).join('\n');
  return `<!doctype html><html><body><h1>Careers</h1><h2>Open positions</h2><ul>${jobs.map((j) => `<li><a href="/j">${j}</a></li>`).join('')}</ul>${extra.map((e) => `<p>${e}</p>`).join('')}${filler}</body></html>`;
}
