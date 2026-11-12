/**
 * M1 fix round 2 — data-in parsers: B1-RA01 (Markdown line regexes linear, every \p{White_Space}
 * folded), B1-RA02/RA05 (robots.txt keeps every rule; a spent work budget stops the crawl with its own
 * warning), B1-RA03 (remote keyword must prefix the list containing Canada), B1-RA04
 * (default-ignorable and unassigned code points stripped).
 */
import { describe, expect, it } from 'vitest';
import { loadAdjustedMs } from '../../helpers/perf';
import { fetchPortfolioCandidates } from '../../../src/main/ingest';
import { cleanText } from '../../../src/main/ingest/sanitize';
import { markdownToText } from '../../../src/main/ingest/markdown';
import { MAX_ROBOTS_CHARS, parseRobots } from '../../../src/main/ingest/robots';
import { MAX_TEXT_FILE_BYTES, parseTextFileCandidates } from '../../../src/main/ingest/textfile';
import { normalizeWhitespace } from '../../../src/main/pipeline/html';
import { parseLocation } from '../../../src/main/pipeline/location';
import { PORTFOLIO_HOST, html, testClient } from '../../unit/ingest/helpers';

const BUDGET_MS = 200;
const enc = (s: string) => new TextEncoder().encode(s);
function timed(fn: () => unknown): number {
  fn();
  return loadAdjustedMs(fn);
}

// Every JS `\s` character that is not a line break Markdown splits on.
const SPACES = ['\t', '\u000b', '\u000c', ' ', '\u0085', ' ', ' ', ' ', ' ', ' ', ' ', ' ', ' ', '　'];

describe('B1-RA01: Markdown at the cap stays under 200 ms for every whitespace character', () => {
  it.each(SPACES.map((c) => [c.codePointAt(0)!.toString(16), c] as const))('U+%s runs', (_hex, sp) => {
    const run = sp.repeat(1990);
    const shapes = [
      `a${run}b`, // closing-hash regex
      `|${run}b`, // table separator
      `# t${run}#x`,
      `-${run}x`,
      `${run}|${run}`,
    ];
    for (const shape of shapes) {
      const md = Array.from({ length: Math.floor(200_000 / shape.length) }, () => shape).join('\n');
      expect(timed(() => markdownToText(md))).toBeLessThan(BUDGET_MS);
      const file = Array.from({ length: 3 }, (_, i) => `## P${i}\n\n${Array.from({ length: 25 }, () => shape).join('\n')}\n`).join('\n');
      expect(enc(file).length).toBeLessThanOrEqual(MAX_TEXT_FILE_BYTES);
      expect(timed(() => parseTextFileCandidates({ fileName: 'a.md', content: enc(file) }))).toBeLessThan(BUDGET_MS);
    }
  });

  it('normalizeWhitespace folds every \\p{White_Space} char except the newline', () => {
    expect(normalizeWhitespace(`a${SPACES.join('')}b\nc`)).toBe('a b\nc');
  });

  it('closing hashes and table separators keep their meaning', () => {
    expect(markdownToText('## Title ##')).toBe('Title');
    expect(markdownToText('## C#')).toBe('C#');
    expect(markdownToText('## a #b')).toBe('a #b');
    expect(markdownToText('| a | b |\n| :--- | ---: |\n| 1 | 2 |')).toBe('a | b\n1 | 2');
    expect(markdownToText('| a |\n|--||--|')).toBe('a\n-- | --'); // an empty cell: not a separator row
    expect(markdownToText('--')).toBe('');
  });
});

describe('B1-RA02 / RA05: robots.txt', () => {
  it('every Disallow is kept, however many rules come first', () => {
    const lines = ['User-agent: *'];
    for (let i = 0; i < 20_000; i++) lines.push(`Allow: /blog/${i}/`);
    lines.push('Disallow: /private/');
    const text = lines.join('\n');
    expect(text.length).toBeLessThan(MAX_ROBOTS_CHARS);
    const r = parseRobots(text);
    expect(r.isAllowed('/private/cv.html')).toBe(false);
    expect(r.isAllowed('/blog/19999/x')).toBe(true);
    expect(r.exhausted()).toBe(false);
  });

  it('a hostile robots.txt spends its budget: exhausted() turns true (and answers fail closed)', () => {
    const lines = ['User-agent: *'];
    for (let n = 0; lines.join('\n').length < MAX_ROBOTS_CHARS - 100; n++) {
      for (let k = 0; k < 500; k++) lines.push(`Disallow: /*a*a*a*${n * 500 + k}b`);
    }
    const r = parseRobots(lines.join('\n'));
    const long = `/${'a'.repeat(1900)}`;
    let i = 0;
    const ms = timed(() => {
      while (!r.exhausted() && i < 10_000) r.isAllowed(`${long}${i++}`);
    });
    expect(r.exhausted()).toBe(true);
    expect(r.isAllowed('/')).toBe(false);
    expect(ms).toBeLessThan(1000);
  });

  it('the crawler stops with a "too complex" warning instead of reporting pages as disallowed', async () => {
    const lines = ['User-agent: *'];
    for (let n = 0; lines.join('\n').length < MAX_ROBOTS_CHARS - 100; n++) {
      for (let k = 0; k < 500; k++) lines.push(`Disallow: /*q*q*${n * 500 + k}z`);
    }
    const links = Array.from({ length: 20 }, (_, i) => `<a href="/p${'a'.repeat(1800)}${i}.html">p${i}</a>`).join('');
    const body = `<h2>Weather Dashboard</h2><p>${'A small dashboard that shows the weather for any city in Canada. '.repeat(5)}</p>${links}`;
    const { http } = testClient(
      {
        [`${PORTFOLIO_HOST}/robots.txt`]: { status: 200, headers: { 'content-type': 'text/plain' }, body: lines.join('\n') },
        [`${PORTFOLIO_HOST}/`]: html(body),
      },
      [PORTFOLIO_HOST],
    );
    const out = await fetchPortfolioCandidates(http, { url: `https://${PORTFOLIO_HOST}/`, maxPages: 50 });
    expect(out.warnings.some((w) => w.includes('robots.txt') && w.includes('too complex'))).toBe(true);
    expect(out.warnings.some((w) => w.includes('robots.txt disallows'))).toBe(false);
    // What was read before the stop is kept.
    expect(out.items.some((i) => i.fields.title === 'Weather Dashboard')).toBe(true);
  });
});

describe('B1-RA03: the remote keyword must prefix the list that contains Canada', () => {
  it.each(['Canada / Remote US', 'Remote (EMEA) / Canada', 'Canada | Remote - UK', 'Canada or Remote US'])('%s → not remote_ca', (s) => {
    expect(parseLocation(s)).toMatchObject({ canada: 'yes', remote: 'unknown' });
  });
  it.each(['Remote US/Canada', 'Remote: USA, UK / Canada', 'Remote US / Canada / Mexico', 'Fully remote US / Canada', 'Canada (Remote)', 'Remote Canada / US'])(
    '%s → remote_ca',
    (s) => {
      expect(parseLocation(s)).toMatchObject({ canada: 'yes', remote: 'remote_ca' });
    },
  );
});

describe('B1-RA04: default-ignorable and unassigned code points', () => {
  it('are stripped; assigned visible text is kept', () => {
    expect(cleanText('a͏bᅟcㅤdﾠe឴f᠋g\u{e0080}h\u{e0fff}i͸j')).toBe('abcdefghij');
    expect(cleanText('Café 東京 😀 مرحبا ñ')).toBe('Café 東京 😀 مرحبا ñ');
  });
});
