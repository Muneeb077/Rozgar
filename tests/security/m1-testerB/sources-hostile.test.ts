/**
 * M1 tester B — hostile job-source input (SECURITY §4.4, §4.8 "parsed as data with size caps and
 * timeouts"; html.ts claims "every step is linear in the input size").
 */
import { describe, expect, it } from 'vitest';
import { loadAdjustedMs } from '../../helpers/perf';
import { htmlToText, inlineText } from '../../../src/main/pipeline/html';
import { parseLocation } from '../../../src/main/pipeline/location';
import { detectLanguage } from '../../../src/main/pipeline/language';
import { classifyRoleFamily, inferLevel } from '../../../src/main/pipeline/classify';
import { normalizeTitle, canonicalUrl } from '../../../src/main/pipeline/dedupe';
import { extractApplyEmail } from '../../../src/main/pipeline/normalize';
import { csvRecords, parseJobBankCsv } from '../../../src/main/sources/jobbank';
import { detectBoard } from '../../../src/main/sources/board-slug';

function timed(fn: () => unknown): number {
  return loadAdjustedMs(fn);
}

describe('htmlToText: hostile markup never survives', () => {
  const HOSTILE = [
    '<script>alert(1)</script>ok',
    '<SCRIPT type="module">fetch("//x")</SCRIPT >ok',
    '<scr<script></script>ipt>alert(1)</script>ok',
    '<style>body{background:url(javascript:alert(1))}</style>ok',
    '<img src=x onerror=alert(1)>ok',
    '<a href="javascript:alert(1)" onclick="x()">ok</a>',
    '<svg><script>alert(1)</script></svg>ok',
    '<iframe srcdoc="<script>alert(1)</script>"></iframe>ok',
    '&lt;script&gt;alert(1)&lt;/script&gt;ok',
    '&amp;lt;img src=x onerror=alert(1)&amp;gt;ok',
    '&#60;script&#62;alert(1)&#60;/script&#62;ok',
    '&#x3c;iframe src=javascript:alert(1)&#x3e;ok',
    '<!--><script>alert(1)</script>-->ok',
    '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>ok',
    '<<script>script>alert(1)<</script>/script>ok',
    '<noscript><p title="</noscript><img src=x onerror=alert(1)>">ok',
    '<textarea><script>alert(1)</script></textarea>ok',
    '\u0000<script\u0000>alert(1)</script>ok',
  ];
  it.each(HOSTILE)('%s', (html) => {
    const out = htmlToText(html);
    expect(out).not.toMatch(/<[a-zA-Z/!?]/);
    expect(out.toLowerCase()).not.toContain('<script');
    expect(out).not.toMatch(/onerror\s*=|onclick\s*=/i);
  });
});

describe('ReDoS / quadratic-time probes (time-boxed)', () => {
  // Generous budget so CI noise never matters: a linear pass over 200 KB takes a few ms.
  const BUDGET_MS = 750;

  it('B1-B01: htmlToText is quadratic on nested unterminated tags (`<a<a<a...>>>`)', () => {
    // 120 KB of input (a 1 MB description, the documented input cap, takes minutes). The ANY_TAG_RE do/while loop removes one innermost tag per full pass.
    const s = '<a'.repeat(30_000) + '>'.repeat(30_000);
    expect(timed(() => htmlToText(s))).toBeLessThan(BUDGET_MS);
  });

  it('B1-B01: inlineText (Job Bank employer cells, titles) inherits the same cost per field', () => {
    const field = '<b'.repeat(10_000) + '>'.repeat(10_000);
    const ms = timed(() => {
      for (let i = 0; i < 4; i++) inlineText(field);
    });
    expect(ms).toBeLessThan(BUDGET_MS);
  });

  const N = 100_000;
  const SHAPES: Record<string, string> = {
    spaces: ' '.repeat(N) + 'x',
    dashSpaces: ' -'.repeat(N / 2),
    remoteDash: 'remote-'.repeat(N / 7),
    parens: '('.repeat(N),
    brackets: '['.repeat(N),
    workday: 'CA-ON-'.repeat(N / 6),
    orChain: ' or'.repeat(N / 3),
    emailish: 'a.'.repeat(N / 2) + '@',
    entities: '&#'.repeat(N / 2),
    ltSlash: '</'.repeat(N / 2),
    commentOpen: '<!--'.repeat(N / 4),
    scriptOpen: '<script'.repeat(N / 7),
  };
  const FNS: Record<string, (s: string) => unknown> = {
    parseLocation: (s) => parseLocation(s),
    detectLanguage: (s) => detectLanguage(s, s),
    classifyRoleFamily: (s) => classifyRoleFamily(s, s),
    inferLevel: (s) => inferLevel(s),
    normalizeTitle: (s) => normalizeTitle(s),
    canonicalUrl: (s) => canonicalUrl(`https://jobs.lever.co/${s}`),
    extractApplyEmail: (s) => extractApplyEmail(s),
    detectBoard: (s) => detectBoard(`https://boards.greenhouse.io/${s}`),
  };
  for (const [fn, f] of Object.entries(FNS)) {
    it(`${fn} stays fast on every pathological shape`, () => {
      for (const [name, s] of Object.entries(SHAPES)) {
        expect(timed(() => f(s)), `${fn} / ${name}`).toBeLessThan(BUDGET_MS);
      }
      // Explicit timeout (B1-05): heavy fixture, ~1-3 s idle, over Vitest's 5 s default under full parallel load.
    }, 30_000);
  }
});

describe('Job Bank CSV bombs', () => {
  it('a field that is all doubled quotes, or an unterminated quote, parses in linear time and stays capped', () => {
    const quotes = `employer name\n"${'""'.repeat(500_000)}"\n`;
    let rows: string[][] = [];
    expect(timed(() => (rows = [...csvRecords(quotes, ',')]))).toBeLessThan(750);
    expect(rows[1]![0]!.length).toBeLessThanOrEqual(20_000);
    const open = `employer name\n"${'x'.repeat(1_000_000)}`;
    expect(timed(() => [...csvRecords(open, ',')])).toBeLessThan(750);
  });

  it('a record with a million delimiters is cut to the field cap', () => {
    const wide = `employer name\n${','.repeat(1_000_000)}\n`;
    const rows = [...csvRecords(wide, ',')];
    expect(rows[1]!.length).toBeLessThanOrEqual(500);
  });

  it('employer names never carry markup or formula characters into candidates', () => {
    const csv = 'employer name\n"<img src=x onerror=alert(1)>Acme"\n"&lt;script&gt;Evil Corp"\n';
    const r = parseJobBankCsv(csv);
    for (const c of r.companies) expect(c.name).not.toMatch(/<[a-zA-Z/!?]/);
  });
});
