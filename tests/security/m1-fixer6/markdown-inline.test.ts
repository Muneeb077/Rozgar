/**
 * M1 fix round 3 (Fixer 6) — B1-RA01 (reopened): Markdown `inline()` is a set of linear scanners now.
 * They must agree with the former regexes (adjusted only where those skipped a one-character span,
 * `**a**` / `*a*` / `~~a~~`, which the scanners now unwrap too) and stay linear on hostile shapes.
 */
import { describe, expect, it } from 'vitest';
import { inline, markdownToText, MAX_MARKDOWN_INPUT } from '../../../src/main/ingest/markdown';
import { MAX_TEXT_FILE_BYTES, parseTextFileCandidates } from '../../../src/main/ingest/textfile';
import { loadAdjustedMs } from '../../helpers/perf';

/** The former implementation, with `{0,499}…[^…\s]` where it required two characters. */
function reference(line: string): string {
  return line
    .replace(/!\[[^\]\n]{0,500}\]\([^)\n]{0,2000}\)/g, '')
    .replace(/!\[[^\]\n]{0,500}\]\[[^\]\n]{0,200}\]/g, '')
    .replace(/\[([^\]\n]{0,500})\]\([^)\n]{0,2000}\)/g, '$1')
    .replace(/\[([^\]\n]{1,500})\]\[[^\]\n]{0,200}\]/g, '$1')
    .replace(/`([^`\n]{1,500})`/g, '$1')
    .replace(/(\*\*|__)(?=\S)([^\n]{0,499}?\S)\1/g, '$2')
    .replace(/(^|[\s(])\*(?=\S)([^*\n]{0,499}[^*\s])\*(?=$|[\s).,;:!?])/g, '$1$2')
    .replace(/~~(?=\S)([^~\n]{0,499}[^~\s])~~/g, '$1');
}

let seed = 42;
const rnd = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >>> 8) % n;

describe('B1-RA01: inline scanners match the former regexes', () => {
  it('on 30,000 random lines over a Markdown-heavy alphabet', () => {
    const alphabet = ['[', ']', '(', ')', '!', '*', '_', '`', '~', ' ', 'a', 'b', '\u2028', '\u00a0', '.', ':', 'x'];
    for (let i = 0; i < 30_000; i++) {
      const len = 1 + rnd(40);
      let line = '';
      for (let k = 0; k < len; k++) line += alphabet[rnd(alphabet.length)];
      expect(inline(line), JSON.stringify(line)).toBe(reference(line));
    }
  });

  it('at the length bounds (500-char text, 2,000-char URL, 200-char ref)', () => {
    for (const n of [499, 500, 501]) {
      for (const line of [
        `[${'a'.repeat(n)}](u)`,
        `![${'a'.repeat(n)}](u)`,
        `[t](${'u'.repeat(n * 4)})`,
        `[t][${'r'.repeat(n / 2.5)}]`,
        `\`${'c'.repeat(n)}\``,
        `**${'b'.repeat(n)}**`,
        `x *${'e'.repeat(n)}* y`,
        `~~${'s'.repeat(n)}~~`,
      ]) {
        expect(inline(line)).toBe(reference(line));
      }
    }
  });

  it('keeps real README prose', () => {
    expect(inline('**Bold** and *em* and ~~gone~~ with [a link](https://x.test), `code`, ![img](i.png) and [ref][1].')).toBe(
      'Bold and em and gone with a link, code,  and ref.',
    );
    expect(inline('[![build](https://ci/badge.svg)](https://ci) **a**')).toBe(' a');
  });
});

describe('B1-RA01 (reopened): linear on every bracket / emphasis shape', () => {
  const BUDGET_MS = 200;
  const timed = loadAdjustedMs;
  const doc = (unit: string, lineLen = 2_000) => {
    const line = unit.repeat(Math.ceil(lineLen / unit.length)).slice(0, lineLen);
    return Array.from({ length: Math.ceil(MAX_MARKDOWN_INPUT / (lineLen + 1)) }, () => line).join('\n').slice(0, MAX_MARKDOWN_INPUT);
  };
  it.each(['[', '![', '](', '![a](', '[a](', '[a][', '[a]', '`', '**', '__', '**a', '*a ', '~~', '~~a', '(*', ' *a*'])('%j lines at 200 k convert in under 200 ms', (unit) => {
    expect(timed(() => markdownToText(doc(unit)))).toBeLessThan(BUDGET_MS);
  });

  it('a 1 MiB .md text file of "![a](" lines parses in under 200 ms', () => {
    const body = Array.from({ length: 160 }, () => '![a]('.repeat(400).slice(0, 2_000)).join('\n');
    const content = Array.from({ length: 3 }, (_, i) => `## Project ${i}\n\n${body}\n`).join('\n');
    expect(new TextEncoder().encode(content).length).toBeLessThanOrEqual(MAX_TEXT_FILE_BYTES);
    expect(timed(() => parseTextFileCandidates({ fileName: 'a.md', content: new TextEncoder().encode(content) }))).toBeLessThan(BUDGET_MS);
  });
});
