import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  IngestError,
  createIngestService,
  readTextFileCapped,
  registerIngestHandlers,
} from '../../../src/main/ingest';
import { IpcHandlerError, type IpcHandlers } from '../../../src/main/ipc/router';
import { ImportResultSchema } from '../../../src/shared/contracts/content';
import { tempDir } from '../../helpers/security-core';
import { PORTFOLIO_HOST, fixture, fixtureBytes, html, json, memoryStore, noSleep, testClient, texItem } from './helpers';

const page1 = JSON.parse(fixture('github/repos-octocat-page1.json')) as unknown[];
const readme = JSON.parse(fixture('github/readme-spoon-knife.json')) as unknown;
const ctx = { event: {} as never };

function routes() {
  return {
    'api.github.com/users/octocat/repos': json(page1),
    // GitHub logins are case-insensitive.
    'api.github.com/users/OctoCat/repos': json(page1),
    'api.github.com/repos/octocat/Spoon-Knife/readme': json(readme),
    [`${PORTFOLIO_HOST}/robots.txt`]: { status: 404 },
    [`${PORTFOLIO_HOST}/`]: html(fixture('portfolio/index.html')),
    [`${PORTFOLIO_HOST}/projects/weather.html`]: html(fixture('portfolio/weather.html')),
  };
}

function setup(initial = [texItem('proj-spoon', 'Spoon-Knife', 'Demo fork repository from the resume')]) {
  const { http, requests } = testClient(routes());
  const store = memoryStore(initial);
  const service = createIngestService({ http, content: store, github: { retry: noSleep } });
  return { http, requests, store, service };
}

describe('ingest service', () => {
  it('imports GitHub into the pool and is idempotent on re-import', async () => {
    const { service, store } = setup();
    const first = await service.github('octocat');
    expect(ImportResultSchema.safeParse(first).success).toBe(true);
    // Spoon-Knife is already on the resume (tex): skipped with its summary bullet, the tex item untouched.
    // Added: 3 repositories + the summary bullets of the 2 that have a description (B1-A05).
    expect(first).toMatchObject({ added: 5, updated: 0, skipped: 2 });
    expect(store.items.has('gh-octocat-spoon-knife.b1')).toBe(false);
    expect(store.items.get('proj-spoon')!.text).toBe('Demo fork repository from the resume');
    expect(store.items.has('gh-octocat-spoon-knife')).toBe(false);
    const snapshot = JSON.stringify([...store.items.values()]);

    const second = await service.github('octocat');
    expect(second).toMatchObject({ added: 0, updated: 0, skipped: 7 });
    expect(JSON.stringify([...store.items.values()])).toBe(snapshot);
    expect(store.writes).toBe(1);

    // A different spelling of the login lands on the same items.
    const third = await service.github('OctoCat');
    expect(third).toMatchObject({ added: 0, updated: 0 });
  });

  it('imports the portfolio through a client that allows the portfolio host, idempotently', async () => {
    const { service, store, http } = setup([]);
    expect(http.allowedHosts()).not.toContain(PORTFOLIO_HOST);
    const first = await service.portfolio(`https://${PORTFOLIO_HOST}/`);
    // 3 projects + their summary bullets (B1-A05).
    expect(first).toMatchObject({ added: 6, updated: 0, skipped: 0 });
    const second = await service.portfolio(`https://${PORTFOLIO_HOST}/`);
    expect(second).toMatchObject({ added: 0, updated: 0, skipped: 6 });
    expect(store.items.size).toBe(6);
  });

  it('imports a text file idempotently and updates changed items in place', async () => {
    const { service, store } = setup([]);
    const md = fixtureBytes('textfile/notes.md');
    const first = await service.textFile('notes.md', md);
    expect(first.added).toBe(12);
    expect((await service.textFile('notes.md', md))).toMatchObject({ added: 0, updated: 0, skipped: 12 });

    const edited = md.toString('utf8').replace('Reduced water use by 30%', 'Reduced water use by 35%');
    const third = await service.textFile('notes.md', edited);
    expect(third).toMatchObject({ added: 0, updated: 1 });
    expect(store.items.get('txt-notes-plant-watering-bot.b1')!.text).toBe('Reduced water use by 35% over a summer');
    expect(store.items.size).toBe(12);
  });

  it('rejects a concurrent import of the same kind', async () => {
    const { service } = setup([]);
    const a = service.github('octocat');
    await expect(service.github('octocat')).rejects.toBeInstanceOf(IngestError);
    await a;
  });
});

describe('registerIngestHandlers', () => {
  it('wires the three channels and turns IngestError into a user-facing IpcHandlerError', async () => {
    const { service, store } = setup([]);
    const handlers: IpcHandlers = {};
    let chosen: string | null = null;
    registerIngestHandlers(handlers, {
      service,
      chooseTextFile: () => Promise.resolve(chosen),
      readTextFile: (p) => Promise.resolve({ fileName: p, bytes: fixtureBytes('textfile/plain.txt') }),
    });

    expect(await handlers['ingest.github']!({ user: 'octocat' }, ctx)).toMatchObject({ added: 7 });
    expect(await handlers['ingest.textFile']!(undefined, ctx)).toBeNull();
    chosen = 'plain.txt';
    expect(await handlers['ingest.textFile']!(undefined, ctx)).toMatchObject({ added: 4 });
    expect(store.items.size).toBe(11);

    const err = await Promise.resolve(handlers['ingest.github']!({ user: 'nobody' }, ctx)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IpcHandlerError);
    expect((err as Error).message).toBe('GitHub user nobody was not found');
  });
});

describe('readTextFileCapped', () => {
  let cleanup: (() => void) | null = null;
  afterEach(() => cleanup?.());

  it('reads small text files and refuses big, odd or missing ones', async () => {
    const t = tempDir('rozgar-ingest-');
    cleanup = () => t.cleanup();
    const ok = join(t.dir, 'notes.md');
    writeFileSync(ok, 'hello');
    expect(await readTextFileCapped(ok)).toEqual({ fileName: 'notes.md', bytes: new Uint8Array(Buffer.from('hello')) });

    const big = join(t.dir, 'big.txt');
    writeFileSync(big, Buffer.alloc(2048));
    await expect(readTextFileCapped(big, 1024)).rejects.toMatchObject({ code: 'too_large' });

    await expect(readTextFileCapped(join(t.dir, 'x.exe'))).rejects.toMatchObject({ code: 'unsupported' });
    await expect(readTextFileCapped(join(t.dir, 'missing.txt'))).rejects.toMatchObject({ code: 'not_found' });
    const dir = join(t.dir, 'folder.txt');
    mkdirSync(dir);
    await expect(readTextFileCapped(dir)).rejects.toBeInstanceOf(IngestError);
  });
});
