/**
 * M1 tester A — security of M1-6 ingestion: ReDoS, invisible characters, robots, redirects, rate limits,
 * and `readTextFileCapped` path/size handling. Open bugs are `it.fails` with their ledger id
 * (docs/loop/M1/bugs-testerA.md).
 */
import { execFileSync } from 'node:child_process';
import { constants, closeSync, mkdirSync, openSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expectElapsedWithin } from '../../helpers/perf';
import {
  createIngestService,
  fetchGithubCandidates,
  fetchPortfolioCandidates,
  parseTextFileCandidates,
  readTextFileCapped,
} from '../../../src/main/ingest';
import { tempDir } from '../../helpers/security-core';
import { PORTFOLIO_HOST, html, json, memoryStore, noSleep, testClient } from '../../unit/ingest/helpers';

const START = `https://${PORTFOLIO_HOST}/`;

function portfolioWith(body: string, robots: { status: number; body?: string } = { status: 404 }) {
  return testClient({ [`${PORTFOLIO_HOST}/robots.txt`]: robots, [`${PORTFOLIO_HOST}/`]: html(body) }, [PORTFOLIO_HOST]);
}

describe('ReDoS / main-process stalls', () => {
  // B1-A01: SPA_SHELL (`<div\b[^<>]*\bid...[^<>]*>`) backtracks quadratically on an unclosed `<div`
  // full of `id=root` attributes. ~240 KB takes seconds; the 3 MiB the importer accepts takes minutes,
  // on the main thread (the AbortSignal can't interrupt a running regex).
  it('B1-A01: an unclosed <div id=root ... start page is processed in under 1 s', async () => {
    const evil = `<html><body><div ${'id=root '.repeat(30_000)}`;
    const { http } = portfolioWith(evil);
    const t = performance.now();
    await fetchPortfolioCandidates(http, { url: START, minTextChars: 0 }).catch(() => undefined);
    expectElapsedWithin(t, 1000);
  }, 60_000);

  // B1-A02: the ATX heading regex `^\s{0,3}#{1,6}\s+(.*?)(\s+#+)?\s*$` is O(n^2) per line on
  // `# a<spaces>x` (lines are capped at 5,000 chars, files at 1 MiB: ~6 s for a full-size file).
  it('B1-A02: a text file of long `# a<spaces>x` lines parses in under 1 s', () => {
    const line = `# a${' '.repeat(4990)}x`;
    const content = `${line}\n`.repeat(80);
    const t = performance.now();
    parseTextFileCandidates({ content, fileName: 'notes.txt' });
    expectElapsedWithin(t, 1000);
  }, 60_000);

  // B1-A08: every unique same-origin link is checked against every robots rule before the page-queue
  // cap applies, and wildcard rules cost O(path x pattern). A ~130 KB robots.txt (cap is 512 KiB) plus
  // one page with 200 long links stalls the main thread for ~7 s.
  it('B1-A08: robots.txt with many wildcard rules and a link-heavy page stays under 2 s', async () => {
    const robots = `User-agent: *\n${'Disallow: /*a*a*a*a*a*b\n'.repeat(5000)}Disallow: /${'*a'.repeat(5000)}\n`;
    const page = `<h2>Project</h2><p>${'word '.repeat(60)}</p>${Array.from({ length: 200 }, (_, i) => `<a href="/${'a'.repeat(1500)}${i}">x</a>`).join('')}`;
    const { http } = portfolioWith(page, { status: 200, body: robots });
    const t = performance.now();
    await fetchPortfolioCandidates(http, { url: START, maxPages: 3 });
    expectElapsedWithin(t, 2000);
  }, 60_000);
});

describe('invisible / control characters', () => {
  const TAGS = '\u{E0049}\u{E0047}\u{E004E}\u{E004F}\u{E0052}\u{E0045}'; // "IGNORE" in Unicode tag characters
  it('C0/C1 controls, bidi overrides/isolates, zero-width and BOM are removed from text files', () => {
    const content = `# Weather Pro\u202ejec\u2066t\u200b\n- a\u0007b\u009bc\ufeffd\u061ce\u200ff\n`;
    const out = parseTextFileCandidates({ content, fileName: 'a.md' });
    const all = JSON.stringify(out.items);
    // eslint-disable-next-line no-control-regex
    expect(all).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\u061c]/);
    expect(out.items[0]!.fields.title).toBe('Weather Project');
  });

  // B1-A07: Unicode tag characters (U+E0000–E007F, invisible "ASCII smuggling" used for hidden prompt
  // injection), variation selectors and private-use glyphs survive `cleanText`. Ingested text goes to
  // the content pool, i.e. into LLM prompts and the resume (private-use glyphs fail the ATS icon check).
  it('B1-A07: Unicode tag characters and private-use glyphs are stripped from ingested text', () => {
    const out = parseTextFileCandidates({ content: `# Weather App\nA dashboard${TAGS}.\n`, fileName: 'a.md' });
    const text = out.items.map((i) => i.text).join('');
    expect(text).not.toMatch(/[\u{E0000}-\u{E007F}-]/u);
  });

  it('a README with control-character noise is rejected as not text, not imported', async () => {
    const readme = Buffer.from(`${'\u0001\u0002\u0003'.repeat(200)}hello`).toString('base64');
    const { http } = testClient({
      'api.github.com/users/eve/repos': json([{ name: 'r', owner: { login: 'eve' }, html_url: 'https://github.com/eve/r', pushed_at: '2026-11-01T00:00:00Z' }]),
      'api.github.com/repos/eve/r/readme': json({ encoding: 'base64', content: readme }),
    });
    const out = await fetchGithubCandidates(http, { user: 'eve', retry: noSleep });
    expect(out.items[0]!.text).not.toContain('hello');
    expect(out.warnings.some((w) => w.includes('not readable text'))).toBe(true);
  });
});

describe('robots, redirects, rate limits', () => {
  it('robots.txt Disallow: / for rozgar stops the import before the start page is fetched', async () => {
    const { http, requests } = portfolioWith('<h2>X</h2>', { status: 200, body: 'User-agent: Rozgar\nDisallow: /\n\nUser-agent: *\nAllow: /\n' });
    const out = await fetchPortfolioCandidates(http, { url: START });
    expect(out.items).toEqual([]);
    expect(requests.map((r) => r.url.pathname)).toEqual(['/robots.txt']);
  });

  it('a robots.txt 5xx means nothing is read', async () => {
    const { http, requests } = portfolioWith('<h2>X</h2>', { status: 503 });
    const out = await fetchPortfolioCandidates(http, { url: START });
    expect(out.items).toEqual([]);
    expect(requests).toHaveLength(1);
  });

  it('links to other hosts and other schemes are never followed', async () => {
    const page = `<h2>Project One</h2><p>${'useful words '.repeat(10)}</p>
      <a href="https://evil.example.net/x">e</a><a href="http://${PORTFOLIO_HOST}/plain">p</a>
      <a href="javascript:alert(1)">j</a><a href="//evil.example.net/y">s</a><a href="/sub/page">ok</a>`;
    const { http, requests } = testClient(
      {
        [`${PORTFOLIO_HOST}/robots.txt`]: { status: 404 },
        [`${PORTFOLIO_HOST}/`]: html(page),
        [`${PORTFOLIO_HOST}/sub/page`]: html('<p>hi</p>'),
      },
      [PORTFOLIO_HOST],
    );
    const out = await fetchPortfolioCandidates(http, { url: START, minTextChars: 0 });
    expect(requests.every((r) => r.url.hostname === PORTFOLIO_HOST && r.url.protocol === 'https:')).toBe(true);
    expect(requests.map((r) => r.url.pathname)).toEqual(['/robots.txt', '/', '/sub/page']);
    // The stored project link is https and never javascript:.
    expect(out.items[0]!.fields.url).toBe('https://evil.example.net/x');
  });

  it('the service scopes the portfolio host per call: a later GitHub import cannot reach it', async () => {
    const { http } = testClient({ 'api.github.com/users/u/repos': json([]) });
    const store = memoryStore();
    const svc = createIngestService({ http, content: store, github: { retry: noSleep } });
    await svc.portfolio(START).catch(() => undefined);
    await expect(http.getText(START)).rejects.toMatchObject({ code: 'BLOCKED_HOST' });
  });

  it('GitHub 403 with x-ratelimit-remaining: 0 on the first page is a typed rate_limited error', async () => {
    const { http } = testClient({
      'api.github.com/users/u/repos': json({ message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1794330000' }, 403),
    });
    await expect(fetchGithubCandidates(http, { user: 'u', retry: noSleep })).rejects.toMatchObject({ code: 'rate_limited' });
  });

  it('the GitHub token is sent only as a header and never appears in results or errors', async () => {
    const TOKEN = 'github_pat_CANARY1234567890';
    const { http, requests } = testClient({ 'api.github.com/users/u/repos': json({ message: 'Bad credentials' }, {}, 401) });
    const err = await fetchGithubCandidates(http, { user: 'u', token: TOKEN, retry: noSleep }).catch((e: unknown) => e);
    expect(JSON.stringify(err) + String(err)).not.toContain(TOKEN);
    expect(requests[0]!.url.href).not.toContain(TOKEN);
  });

  it('a header-injecting token or username is rejected before any request', async () => {
    const { http, requests } = testClient({});
    await expect(fetchGithubCandidates(http, { user: 'u', token: 'abc\r\nx-evil: 1' })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(fetchGithubCandidates(http, { user: '../../repos/x' })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(requests).toHaveLength(0);
  });
});

describe('readTextFileCapped path handling', () => {
  let tmp: ReturnType<typeof tempDir>;
  beforeEach(() => {
    tmp = tempDir('rozgar-ta-txt-');
  });
  afterEach(() => tmp.cleanup());

  it.skipIf(process.platform === 'win32')('rejects symlinks to devices and directories named .txt', async () => {
    symlinkSync('/dev/zero', join(tmp.dir, 'zero.txt'));
    symlinkSync('/dev/urandom', join(tmp.dir, 'rand.md'));
    mkdirSync(join(tmp.dir, 'dir.txt'));
    for (const name of ['zero.txt', 'rand.md', 'dir.txt']) {
      await expect(readTextFileCapped(join(tmp.dir, name))).rejects.toMatchObject({ code: 'unsupported' });
    }
  });

  it('caps the size at 1 MiB and never reports the full path', async () => {
    const p = join(tmp.dir, 'big.md');
    writeFileSync(p, Buffer.alloc(1024 * 1024 + 1, 0x61));
    const err = (await readTextFileCapped(p).catch((e: unknown) => e)) as Error;
    expect(err).toMatchObject({ code: 'too_large' });
    expect(err.message).not.toContain(tmp.dir);
    const ok = join(tmp.dir, 'ok.md');
    writeFileSync(ok, '# Hi');
    expect(await readTextFileCapped(ok)).toMatchObject({ fileName: 'ok.md' });
  });

  // B1-A06: `open(path, 'r')` on a FIFO blocks until a writer appears, so the import never settles and a
  // libuv threadpool thread stays blocked (four of them stall all fs work in main). The extension check
  // passes for `x.txt`; the `isFile()` check comes after the blocking open.
  it.skipIf(process.platform === 'win32')('B1-A06: a FIFO named .txt is rejected promptly', async () => {
    const fifo = join(tmp.dir, 'pipe.txt');
    execFileSync('mkfifo', [fifo]);
    let timer: NodeJS.Timeout | undefined;
    const outcome = await Promise.race([
      readTextFileCapped(fifo).then(
        () => 'resolved',
        (e: { code?: string }) => `rejected:${e.code}`,
      ),
      new Promise<string>((resolve) => {
        timer = setTimeout(() => resolve('hang'), 1000);
      }),
    ]);
    clearTimeout(timer);
    // Unblock a pending open (if any) so the worker thread is released. With no reader left the
    // non-blocking open fails with ENXIO, which is the fixed behaviour.
    try {
      closeSync(openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK));
    } catch {
      // no reader: nothing to release
    }
    await new Promise((r) => setTimeout(r, 50));
    expect(outcome).toBe('rejected:unsupported');
  });
});
