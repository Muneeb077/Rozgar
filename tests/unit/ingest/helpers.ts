import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHttpClient, type RozgarHttpClient } from '../../../src/main/net';
import type { ContentItem } from '../../../src/shared/contracts/content';
import type { ContentStore } from '../../../src/main/ingest';
import { PUBLIC_IP, fakeResolver, fakeTransport, type FakeReply, type FakeRoute } from '../../helpers/fake-transport';

export const FIXTURES = join(import.meta.dirname, '..', '..', 'fixtures', 'ingest');

export function fixture(path: string): string {
  return readFileSync(join(FIXTURES, path), 'utf8');
}

export function fixtureBytes(path: string): Buffer {
  return readFileSync(join(FIXTURES, path));
}

export function json(body: unknown, headers: Record<string, string> = {}, status = 200): FakeReply {
  return { status, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) };
}

export function html(body: string, status = 200, headers: Record<string, string> = {}): FakeReply {
  return { status, headers: { 'content-type': 'text/html; charset=utf-8', ...headers }, body };
}

export const PORTFOLIO_HOST = 'portfolio.example.com';

/**
 * The real M1-1 HttpClient over a fake transport + resolver, so allowlist, redirect and size rules
 * apply exactly as in production. Nothing reaches a socket.
 */
export function testClient(
  routes: Record<string, FakeRoute | FakeReply>,
  extraHosts: string[] = [],
  options: { maxResponseBytes?: number } = {},
): { http: RozgarHttpClient; requests: { url: URL; headers: Record<string, string> }[] } {
  const t = fakeTransport(routes);
  const resolver = fakeResolver({
    'api.github.com': PUBLIC_IP,
    [PORTFOLIO_HOST]: '93.184.216.34',
    'other.example.org': '93.184.216.35',
    'evil.example.net': '93.184.216.36',
  });
  const base = createHttpClient({ version: '0.1.0', resolver, transport: t.transport, ...options });
  const http = extraHosts.length > 0 ? base.withAllowedHosts(extraHosts) : base;
  return { http, requests: t.requests };
}

export function memoryStore(initial: ContentItem[] = []): ContentStore & { items: Map<string, ContentItem>; writes: number } {
  const items = new Map(initial.map((i) => [i.id, i]));
  const store = {
    items,
    writes: 0,
    list: () => [...items.values()],
    upsert(list: readonly ContentItem[]) {
      store.writes += 1;
      for (const i of list) items.set(i.id, i);
    },
  };
  return store;
}

export function texItem(id: string, title: string, text: string, extra: Partial<ContentItem> = {}): ContentItem {
  return {
    id,
    parentId: null,
    section: 'project',
    text,
    fields: { title },
    source: { kind: 'tex', ref: 'master.tex:10' },
    locked: false, pinned: false,
    order: 0,
    ...extra,
  };
}

export const noSleep = { sleep: () => Promise.resolve(), random: () => 0 };
