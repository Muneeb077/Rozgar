/**
 * M1 fix round 3 (Fixer 6) — B1-RA2-05 (robots budget charged by real work), B1-RA2-06 (no invented
 * cities), B1-RA2-07 (ZWNJ/ZWJ kept inside words of one script and in emoji sequences).
 */
import { describe, expect, it } from 'vitest';
import { MAX_ROBOTS_CHARS, parseRobots } from '../../../src/main/ingest/robots';
import { cleanText } from '../../../src/main/ingest/sanitize';
import { parseLocation } from '../../../src/main/pipeline/location';
import { expectDurationWithin, now } from '../../helpers/perf';

let seed = 5;
const rnd = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >>> 8) % n;
const word = () => Array.from({ length: 4 + rnd(10) }, () => 'abcdefghijklmnopqrstuvwxyz'[rnd(26)]).join('');

function robots(bytes: number, wildcardPct: number): string {
  const lines = ['User-agent: *'];
  let n = 13;
  for (;;) {
    const l = rnd(100) < wildcardPct ? `Disallow: /*${word()}=` : `Disallow: /${word()}/${word()}/`;
    if (n + l.length + 1 > bytes) break;
    lines.push(l);
    n += l.length + 1;
  }
  return lines.join('\n');
}

describe('B1-RA2-05: the robots budget follows the matcher’s real work', () => {
  it.each([0, 10, 25])('an ordinary 512 KiB robots.txt (%i%% wildcards) serves a full 50-page crawl (1,000 links)', (wc) => {
    const text = robots(MAX_ROBOTS_CHARS, wc);
    expect(text.length).toBeGreaterThan(MAX_ROBOTS_CHARS - 100);
    const r = parseRobots(text);
    const t0 = now();
    for (let i = 0; i < 1000; i++) r.isAllowed(`/projects/${word()}/${word()}-${i}`);
    expectDurationWithin(now() - t0, 2_000, 'ordinary robots, 1,000 links');
    expect(r.exhausted()).toBe(false);
  });

  it('rules sharing a long prefix with every path are charged that prefix: the crawl stops within 1 s', () => {
    const prefix = `/${'a'.repeat(480)}`;
    const lines = ['User-agent: *'];
    while (lines.join('\n').length < MAX_ROBOTS_CHARS - 600) lines.push(`Disallow: ${prefix}${word()}`);
    const r = parseRobots(lines.join('\n'));
    let i = 0;
    const t0 = now();
    while (!r.exhausted() && i < 100_000) r.isAllowed(`${prefix}${'a'.repeat(1_000)}${i++}`);
    expectDurationWithin(now() - t0, 1_000, 'hostile robots until exhausted');
    expect(r.exhausted()).toBe(true);
    expect(r.isAllowed('/')).toBe(false);
  });
});

describe('B1-RA2-06: a city only from the gazetteer', () => {
  it.each([
    'Remote - Canada (must reside in BC)',
    'Remote, must live in ON',
    'Canada - Remote (Eastern time zone, ON or QC)',
    'Remote - open to candidates in AB',
    'Remote (BC residents only)',
    'Preferred: Lower Mainland, BC',
    'Head office, ON',
  ])('%j → city null', (s) => {
    expect(parseLocation(s).city).toBeNull();
  });

  it.each([
    ['Toronto, ON', 'Toronto', 'ON'],
    ['Montréal, QC', 'Montréal', 'QC'],
    ['MONTREAL, QC', 'Montréal', 'QC'],
    ['Saint John, NB', 'Saint John', 'NB'],
    ['St. John’s, NL', "St. John's", 'NL'],
    ['Remote - Vancouver, BC', 'Vancouver', 'BC'],
    ['Hybrid (Waterloo, ON)', 'Waterloo', 'ON'],
    ['Quebec City, QC', 'Québec', 'QC'],
  ])('%j → %s, %s', (s, city, province) => {
    expect(parseLocation(s)).toMatchObject({ city, province });
  });

  it('the province is kept when the city is not known', () => {
    expect(parseLocation('Remote - Canada (must reside in BC)')).toMatchObject({ city: null, province: 'BC' });
  });
});

describe('B1-RA2-07: ZWNJ / ZWJ', () => {
  it.each([
    ['Persian ZWNJ', 'می\u200cخواهم'],
    ['Sinhala ZWJ ("Sri Lanka")', 'ශ්\u200dරී ලංකා'],
    ['Malayalam chillu', 'ന്\u200d'],
    ['Malayalam inside a word', 'അവന്\u200dറെ'],
    ['Devanagari half-form', 'क्\u200dष'],
    ['Devanagari eyelash ra', 'र्\u200dय'],
    ['Bengali ra-phala (RAB)', 'র\u200d্যাব'],
    ['Urdu ZWNJ', 'پ\u200cے'],
    ['emoji family (ZWJ sequence)', '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}'],
    ['emoji profession with a skin tone', '\u{1F469}\u{1F3FD}\u200d\u{1F4BB}'],
  ])('%s survives', (_n, s) => {
    expect(cleanText(s)).toBe(s.normalize('NFC'));
  });

  it('an emoji with VS16 before the ZWJ keeps the ZWJ (VS16 itself stays stripped, B1-A07)', () => {
    expect(cleanText('❤\ufe0f\u200d\u{1F525}')).toBe('❤\u200d\u{1F525}');
  });

  it('one joiner per gap between letters of a joining script is kept (at most one bit per letter)', () => {
    expect(cleanText('ب\u200cب\u200dب\u200cب')).toBe('ب\u200cب\u200dب\u200cب');
  });

  it.each([
    ['between Latin letters', 'pass\u200cword', 'password'],
    ['between scripts', 'a\u200dب', 'aب'],
    ['a run of two', 'می\u200c\u200cخواهم', 'میخواهم'],
    ['at the start', '\u200dabc', 'abc'],
    ['at the end', 'abc\u200c', 'abc'],
    ['next to a space', 'ab \u200d cd', 'ab cd'],
    ['between digits', '1\u200d2', '12'],
    ['between Cyrillic letters', 'при\u200cвет', 'привет'],
    ['next to another invisible', 'ب\u200b\u200cب', 'بب'],
    ['ZWNJ inside an emoji sequence', '\u{1F468}\u200c\u{1F469}', '\u{1F468}\u{1F469}'],
  ])('stripped %s', (_n, s, out) => {
    expect(cleanText(s)).toBe(out);
  });
});
