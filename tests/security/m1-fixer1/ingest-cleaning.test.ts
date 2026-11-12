/**
 * M1 fix round 1 — ingestion cleaning strips every invisible / format character (B1-A07).
 */
import { describe, expect, it } from 'vitest';
import { expectElapsedWithin } from '../../helpers/perf';
import { cleanLine, cleanText } from '../../../src/main/ingest/sanitize';

describe('B1-A07: cleanText', () => {
  it.each([
    ['tag characters (ASCII smuggling)', 'a\u{E0049}\u{E0047}\u{E004E}\u{E0001}\u{E007F}b', 'ab'],
    ['variation selectors', 'a️︀b\u{E0100}\u{E01EF}c', 'abc'],
    ['private-use glyphs (BMP and planes 15-16)', 'ab\u{F0000}\u{10FFFD}c', 'abc'],
    ['other format characters (Cf)', 'a‍b⁤c؀d\u{110BD}e\u{1BCA0}f', 'abcdef'],
    ['non-characters', 'a﷐￾b', 'ab'],
  ])('%s are stripped', (_label, input, expected) => {
    expect(cleanText(input)).toBe(expected);
    expect(cleanLine(input)).toBe(expected);
  });

  it('keeps ordinary text, accents, emoji and CJK', () => {
    const text = 'Café – naïve 東京 🚀 C# & 50%';
    expect(cleanText(text)).toBe(text);
  });

  it('is fast on 20,000 invisible characters', () => {
    const input = '\u{E0041}️‍'.repeat(5000);
    const t = performance.now();
    expect(cleanText(input)).toBe('');
    expectElapsedWithin(t, 200);
  });
});
