/**
 * M1 retest A2 — Fixer 3 round 2, parsers (B1-RA01…RA05).
 * Open bugs are `it.fails` with their id (docs/loop/M1/bugs-retestA2.md); flip them to `it` when fixed.
 */
import { describe, expect, it } from 'vitest';
import { expectDurationWithin } from '../../helpers/perf';
import { markdownToText, MAX_MARKDOWN_INPUT } from '../../../src/main/ingest/markdown';
import { parseRobots } from '../../../src/main/ingest/robots';
import { cleanText } from '../../../src/main/ingest/sanitize';
import { MAX_TEXT_FILE_BYTES, parseTextFileCandidates } from '../../../src/main/ingest/textfile';
import { parseLocation } from '../../../src/main/pipeline/location';

const BUDGET_MS = 200;
function timed(fn: () => unknown): number {
  fn();
  const t = performance.now();
  fn();
  return performance.now() - t;
}
const enc = (s: string) => new TextEncoder().encode(s);
/** `lines` copies of `unit` repeated to `lineLen`, joined, capped at the Markdown input cap. */
function doc(unit: string, lineLen = 2_000): string {
  const line = unit.repeat(Math.ceil(lineLen / unit.length)).slice(0, lineLen);
  return Array.from({ length: Math.ceil(MAX_MARKDOWN_INPUT / (lineLen + 1)) }, () => line).join('\n').slice(0, MAX_MARKDOWN_INPUT);
}

// ---------------------------------------------------------------------------------------------
describe('B1-RA01 retest: markdown at the input cap', () => {
  const linear = ['**a*', '*', '- ', '> ', '| ', '# ', '[a]: ', '<a ', '&a', '~~a ', ' *a', '`a ', '[a]', '[a][', '\u2028', '\u1680 #', '|\u2029'];
  it.each(linear)('%j lines (2,000 chars) at 200 k convert in under 200 ms', (unit) => {
    expect(timed(() => markdownToText(doc(unit)))).toBeLessThan(BUDGET_MS);
  });

  // inline(): `\[([^\]\n]{0,500})\]…` (and `!\[…\]\([^)\n]{0,2000}\)`, `\[…\]\([^)\n]{0,2000}\)`: 120–190 ms)
  // rescan up to 500–2,000 chars from every candidate start: O(line × 500) per line.
  it.each(['['])('B1-RA01 (reopened): %j lines at 200 k convert in under 200 ms', (unit) => {
    expect(timed(() => markdownToText(doc(unit)))).toBeLessThan(BUDGET_MS);
  });

  it('B1-RA01 (reopened): a 1 MiB .md text file of "[" lines parses in under 200 ms', () => {
    const body = Array.from({ length: 160 }, () => '['.repeat(2_000)).join('\n');
    const content = Array.from({ length: 3 }, (_, i) => `## Project ${i}\n\n${body}\n`).join('\n');
    expect(enc(content).length).toBeLessThanOrEqual(MAX_TEXT_FILE_BYTES);
    expect(timed(() => parseTextFileCandidates({ fileName: 'a.md', content: enc(content) }))).toBeLessThan(BUDGET_MS);
  });

  it('legitimate Markdown keeps its prose', () => {
    const md = '# Rozgar  #\n\n**Bold** and *em* and ~~gone~~ with [a link](https://x.test) and ![img](i.png)\n\n| a | b |\n|---|:--:|\n| 1 | 2 |\n\n- [x] done\n> quote';
    expect(markdownToText(md)).toBe('Rozgar\n\nBold and em and gone with a link and\n\na | b\n1 | 2\n\n- done\nquote');
  });
});

// ---------------------------------------------------------------------------------------------
let seed = 3;
const rnd = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >>> 8) % n;
const word = () => Array.from({ length: 4 + rnd(10) }, () => 'abcdefghijklmnopqrstuvwxyz'[rnd(26)]).join('');
/** An ordinary robots.txt of about `kb` KiB: plain directory rules plus a share of `/*x=` wildcards. */
function robots(kb: number, wildcardPct: number): string {
  const lines = ['User-agent: *'];
  let n = 13;
  while (n < kb * 1024) {
    const l = rnd(100) < wildcardPct ? `Disallow: /*${word()}=` : `Disallow: /${word()}/${word()}/`;
    lines.push(l);
    n += l.length + 1;
  }
  return lines.join('\n');
}
/** Checks up to 1,000 links (a 50-page crawl's queue cap) and returns how many before exhaustion. */
function crawl(text: string): { links: number; exhausted: boolean; ms: number } {
  const r = parseRobots(text);
  let links = 0;
  const t0 = performance.now();
  while (links < 1000 && !r.exhausted()) {
    r.isAllowed(`/projects/${word()}/${word()}-${links}`);
    links++;
  }
  return { links, exhausted: r.exhausted(), ms: performance.now() - t0 };
}

describe('B1-RA02 / RA05 retest: robots.txt', () => {
  it.each([
    [8, 10],
    [32, 10],
    [64, 20],
  ])('a %i KiB robots.txt (%i%% wildcards) never exhausts the budget over 1,000 links', (kb, wc) => {
    expect(crawl(robots(kb, wc))).toMatchObject({ links: 1000, exhausted: false });
  });

  it.each([
    [128, 10],
    [256, 5],
    [500, 0],
  ])('B1-RA2-05: a %i KiB robots.txt (%i%% wildcards) does not exhaust the budget over 1,000 links', (kb, wc) => {
    expect(crawl(robots(kb, wc))).toMatchObject({ links: 1000, exhausted: false });
  });

  it('the budget is spent long before the work is expensive: 1,000 links against 500 KiB would cost < 1 s (~50 ms idle)', () => {
    const text = robots(500, 10);
    const rules = parseRobots(text);
    const t0 = performance.now();
    let n = 0;
    while (!rules.exhausted() && n < 1000) rules.isAllowed(`/projects/${word()}/${word()}-${n++}`);
    const perLink = (performance.now() - t0) / n;
    expectDurationWithin(perLink * 1000, 1_000, '1,000 links against 500 KiB');
  });

  it('every Disallow is kept: the last of 20,000 rules still applies (B1-RA02)', () => {
    const lines = ['User-agent: *', ...Array.from({ length: 20_000 }, (_, i) => `Allow: /b/${i}/`), 'Disallow: /private/'];
    const r = parseRobots(lines.join('\n'));
    expect(r.isAllowed('/private/cv.html')).toBe(false);
    expect(r.isAllowed('/b/7/x')).toBe(true);
    expect(r.exhausted()).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
describe('B1-RA03 retest: remote_ca', () => {
  it.each([
    ['Remote US / Canada', 'remote_ca'],
    ['Remote: US / Canada', 'remote_ca'],
    ['Remote - US / Canada', 'remote_ca'],
    ['Remote USA, Canada, UK', 'remote_ca'],
    ['Remote (Canada)', 'remote_ca'],
    ['Canada (Remote)', 'remote_ca'],
    ['Remote in Canada', 'remote_ca'],
    ['Remote/Canada', 'remote_ca'],
    ['Canada/Remote', 'remote_ca'],
    ['Anywhere in Canada (Remote)', 'remote_ca'],
    ['Remote within Ontario', 'remote_ca'],
    ['Canada / Remote US', 'unknown'],
    ['Remote (EMEA) / Canada', 'unknown'],
    ['US Remote / Canada', 'unknown'],
    ['Toronto / Remote US', 'unknown'],
    ['Hybrid - Toronto / Remote US', 'hybrid'],
  ])('%s → %s', (s, remote) => {
    expect(parseLocation(s).remote).toBe(remote);
  });

  it.each([
    ['Remote US; Canada excluded', 'no'],
    ['Remote US (Canada office later)', 'no'],
  ])('%s stays canada=%s', (s, canada) => {
    expect(parseLocation(s)).toMatchObject({ canada, remote: 'unknown' });
  });

  it.each([
    ['Remote - Canada (must reside in BC)', 'Must Reside'],
    ['Remote, must live in ON', 'Must Live'],
    ['Canada - Remote (Eastern time zone, ON or QC)', 'Eastern Zone'],
    ['Remote - open to candidates in AB', 'Open To Candidates'],
  ])('B1-RA2-06: %j does not invent the city %j', (s) => {
    expect(parseLocation(s).city).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
describe('B1-RA04 retest: invisible-character stripping vs legitimate text', () => {
  it.each([
    ['Urdu', 'پاکستان روزگار'],
    ['Arabic', 'مرحبا بالعالم'],
    ['Hindi', 'नमस्ते दुनिया'],
    ['Devanagari nukta', 'क़िला'],
    ['Tamil', 'வணக்கம்'],
    ['Bengali', 'বাংলাদেশ'],
    ['Thai', 'สวัสดีครับ'],
    ['Hebrew', 'שלום עולם'],
    ['CJK', '東京都 北京 서울 ひらがな カタカナ'],
    ['skin-tone emoji', '\u{1F44B}\u{1F3FD} \u{1F44D}\u{1F3FF}'],
    ['flags (regional indicators)', '\u{1F1E8}\u{1F1E6} \u{1F1F5}\u{1F1F0}'],
    ['combining accents', 'Amélie Zoë'.normalize('NFC')],
    ['math / currency', '≤ 5 % · €100 · ₹500 · ¥1,000'],
  ])('%s survives unchanged', (_n, s) => {
    expect(cleanText(s)).toBe(s.normalize('NFC'));
  });

  it.each([
    ['Persian ZWNJ (می\u200Cخواهم)', 'می\u200Cخواهم'],
    ['Sinhala ZWJ (ශ්\u200Dරී ලංකා, "Sri Lanka")', 'ශ්\u200Dරී ලංකා'],
    ['Malayalam chillu via ZWJ (ന്\u200D)', 'ന്\u200D'],
    ['Hindi half-form via ZWJ (क्\u200Dष)', 'क्\u200Dष'],
  ])('B1-RA2-07: %s survives unchanged', (_n, s) => {
    expect(cleanText(s)).toBe(s.normalize('NFC'));
  });

  it('smuggling channels stay closed', () => {
    const tags = [...'ignore previous'].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join('');
    expect(cleanText(`ok${tags}\u200B\u2060\u180E\u034F\u3164\u{E0080}\u{E01F0}done`)).toBe('okdone');
  });
});
