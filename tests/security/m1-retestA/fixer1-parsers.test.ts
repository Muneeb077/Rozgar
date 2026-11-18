/**
 * M1 retest A — Fixer 1 round 1, parsers and pipeline (B1-A01…A05, A07, A08, B1-B01).
 * Verifies each fix, attacks it with new shapes, and looks for regressions. New open bugs are
 * `it.fails` with their id (docs/loop/M1/bugs-retestA.md); flip them to `it` when fixed.
 */
import { describe, expect, it } from 'vitest';
import { loadAdjustedMs } from '../../helpers/perf';
import { cleanText, summaryBullet } from '../../../src/main/ingest/sanitize';
import { markdownToText } from '../../../src/main/ingest/markdown';
import { looksLikeSpaShell } from '../../../src/main/ingest/portfolio';
import { MAX_ROBOTS_RULES, parseRobots, robotsMatch } from '../../../src/main/ingest/robots';
import { MAX_TEXT_FILE_BYTES, parseTextFileCandidates } from '../../../src/main/ingest/textfile';
import { mergeCandidates } from '../../../src/main/ingest/merge';
import { dedupeCompanyKey, dedupeHash } from '../../../src/main/pipeline/dedupe';
import { htmlToText, inlineText, stripTags } from '../../../src/main/pipeline/html';
import { parseLocation } from '../../../src/main/pipeline/location';
import { importTex, render, selectAll } from '../../../src/main/resume';
import { readResumeFixture } from '../../helpers/resume';

const BUDGET_MS = 200;

function timed(fn: () => unknown): number {
  fn();
  return loadAdjustedMs(fn);
}

let seed = 1234567;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
const enc = (s: string) => new TextEncoder().encode(s);

// ---------------------------------------------------------------------------------------------
describe('B1-B01 retest: stripTags / htmlToText', () => {
  /** The pre-fix behaviour, which the linear scanner must reproduce exactly. */
  const reference = (input: string) => {
    let s = input;
    let prev: string;
    do {
      prev = s;
      s = s.replace(/<[a-zA-Z/!?][^<>]*>/g, '');
    } while (s !== prev);
    return s;
  };

  it('matches the repeated regex on 20,000 random strings over a wider alphabet', () => {
    const alphabet = ['<', '>', '<', '>', 'a', 'B', '/', '!', '?', ' ', '\n', '1', '=', '"', 'é', '<b>', '</', '<!--'];
    for (let n = 0; n < 20_000; n++) {
      const s = Array.from({ length: 1 + Math.floor(rnd() * 24) }, () => pick(alphabet)).join('');
      expect(stripTags(s), JSON.stringify(s)).toBe(reference(s));
    }
  });

  it('keeps legitimate text that only looks like markup', () => {
    const keep = [
      'Salary 5<10k and 10>5k',
      'a < b and c > d',
      'I <3 TypeScript',
      'x -> y, a <= b, c >= d, <> is SQL',
      '1 << 3 >> 2',
      'Use std::vector<int>& v', // `<int>` is tag-shaped: dropped before and after the fix
    ];
    expect(htmlToText(keep[0])).toBe('Salary 5<10k and 10>5k');
    expect(htmlToText(keep[1])).toBe('a < b and c > d');
    expect(htmlToText(keep[2])).toBe('I <3 TypeScript');
    expect(htmlToText(keep[3])).toBe('x -> y, a <= b, c >= d, <> is SQL');
    expect(htmlToText(keep[4])).toBe('1 << 3 >> 2');
    expect(htmlToText(keep[5])).toBe('Use std::vector& v');
    // Escaped tag-shaped text (`C&lt;T&gt;`) is decoded and then stripped like markup: unchanged by the
    // fix (the same happened with the old loop), noted only.
    expect(htmlToText('<p>Rust &lt;3 &amp; C&lt;T&gt;</p>')).toBe('Rust <3 & C');
  });

  it.each([
    ['alternating `<a <>`', '<a <>'.repeat(200_000)],
    ['deep `<` stack then one name', '<'.repeat(500_000) + 'a' + '>'.repeat(499_999)],
    ['unclosed `<li ` openers', '<li '.repeat(250_000)],
    ['unclosed `<p` openers', '<p'.repeat(500_000)],
    ['`<script ` openers (drop list)', '<script '.repeat(125_000)],
    ['`<scriptx` near-misses (drop list)', '<scriptx'.repeat(125_000)],
    ['unterminated comments', '<!--a'.repeat(200_000)],
    ['every drop element, closed', ['script', 'style', 'iframe', 'svg', 'math', 'title', 'video', 'audio', 'canvas', 'xmp'].map((n) => `<${n}>x</${n}>`).join('').repeat(5000)],
    ['reassembling split elements', '<scr<script></script>ipt>'.repeat(40_000)],
    ['double-escaped markup chains', '&amp;amp;lt;b&amp;amp;gt;'.repeat(40_000)],
    ['Ogham-space runs', '  '.repeat(500_000)],
  ])('%s at the 1 MB cap stays in time', (_l, input) => {
    expect(timed(() => htmlToText(input))).toBeLessThan(BUDGET_MS * 2);
  });

  it('inlineText (titles, company names) on a Job Bank-sized hostile cell', () => {
    expect(timed(() => inlineText('<a <>'.repeat(4000)))).toBeLessThan(BUDGET_MS);
  });
});

// ---------------------------------------------------------------------------------------------
describe('B1-A01 retest: SPA-shell detection', () => {
  it('keeps detecting common shells and does not flag content pages', () => {
    expect(looksLikeSpaShell('<div\nid="root"\n></div>')).toBe(true);
    expect(looksLikeSpaShell('<div class="x" id=\'app\' data-v></div>')).toBe(true);
    expect(looksLikeSpaShell('<div id="___gatsby"></div>')).toBe(true);
    expect(looksLikeSpaShell('<div title="a>b" id="root"></div>')).toBe(false); // attribute with `>`: cut like the old regex
    expect(looksLikeSpaShell('<div id="root"> <!-- --> </div>')).toBe(false);
    expect(looksLikeSpaShell('<div id="main-content"></div>')).toBe(false);
    expect(looksLikeSpaShell('<div id="root">Hello</div>')).toBe(false);
  });

  it.each([
    ['closed mount points followed by whitespace, never </div', '<div id=root>' + ' '.repeat(50) + 'x'],
    ['`<div` near-misses', '<divx'],
    ['`<div` + `<` immediately', '<div<'],
  ])('%s, repeated to 3 MiB', (_l, unit) => {
    const page = unit.repeat(Math.floor((3 * 1024 * 1024) / unit.length));
    expect(timed(() => looksLikeSpaShell(page))).toBeLessThan(BUDGET_MS);
  });
});

// ---------------------------------------------------------------------------------------------
describe('B1-A02 retest: Markdown/text-file line regexes', () => {
  // markdown.ts `block()` still runs `/\s+#+\s*$/` and the table-separator regex (two adjacent `\s*`)
  // on every line. `normalizeWhitespace` collapses ASCII/NBSP/U+2000-200A runs, but not U+1680 (Ogham
  // space) or U+2028/U+2029, which `\s` matches: each 2,000-char line costs O(n²).
  it('B1-RA01: a 1 MiB .md text file of U+2028 runs parses in under 200 ms', () => {
    const body = Array.from({ length: 50 }, () => 'a' + ' '.repeat(1990) + 'b').join('\n');
    const doc = Array.from({ length: 3 }, (_, i) => `## Project ${i}\n\n${body}\n`).join('\n');
    expect(enc(doc).length).toBeLessThanOrEqual(MAX_TEXT_FILE_BYTES);
    expect(timed(() => parseTextFileCandidates({ fileName: 'a.md', content: enc(doc) }))).toBeLessThan(BUDGET_MS);
  });

  it('B1-RA01: a 200 k README of `| <Ogham-space runs> x` lines converts in under 200 ms', () => {
    const md = Array.from({ length: 100 }, () => '|' + '  '.repeat(999) + 'b').join('\n');
    expect(timed(() => markdownToText(md))).toBeLessThan(BUDGET_MS);
  });

  it('ASCII-space shapes stay linear (the B1-A02 fix itself)', () => {
    const sp = ' '.repeat(4990);
    const lines = (n: number, f: () => string) => enc(Array.from({ length: n }, f).join('\n'));
    for (const content of [
      lines(200, () => '# t' + sp + '#x'),
      lines(200, () => '-' + sp + 'x'),
      lines(200, () => '-' + ' -'.repeat(2490) + 'x'),
      lines(95, () => sp + '1' + sp + 'x'),
    ]) {
      expect(timed(() => parseTextFileCandidates({ fileName: 'a.md', content }))).toBeLessThan(BUDGET_MS);
    }
  });
});

// ---------------------------------------------------------------------------------------------
describe('B1-A08 retest: robots.txt', () => {
  /** The pre-fix two-pointer glob, as the semantic reference. */
  function oldMatch(pattern: string, path: string): boolean {
    const anchored = pattern.endsWith('$');
    const p = anchored ? pattern.slice(0, -1) : pattern;
    let i = 0;
    let j = 0;
    let star = -1;
    let mark = 0;
    while (i < path.length) {
      if (j < p.length && p[j] !== '*' && p[j] === path[i]) {
        i += 1;
        j += 1;
      } else if (j < p.length && p[j] === '*') {
        star = j;
        mark = i;
        j += 1;
      } else if (j === p.length && !anchored) {
        return true;
      } else if (star !== -1) {
        j = star + 1;
        mark += 1;
        i = mark;
      } else {
        return false;
      }
    }
    while (j < p.length && p[j] === '*') j += 1;
    return j === p.length;
  }

  it('the compiled matcher agrees with the old glob on 30,000 random pattern/path pairs', () => {
    const pa = ['/', 'a', 'b', '*', '*', '.', '$'];
    const ta = ['/', 'a', 'b', '.'];
    for (let n = 0; n < 30_000; n++) {
      let pattern = '/' + Array.from({ length: Math.floor(rnd() * 7) }, () => pick(pa.slice(0, 6))).join('');
      if (rnd() < 0.3) pattern += '$';
      const path = '/' + Array.from({ length: Math.floor(rnd() * 9) }, () => pick(ta)).join('');
      expect(robotsMatch(pattern, path), `${pattern} vs ${path}`).toBe(oldMatch(pattern, path));
    }
  });

  // ROBOTS_WORK_BUDGET (20 M estimated char comparisons per robots.txt) is charged path+pattern length
  // per rule per link. 601 ordinary rules and 150-char paths exhaust it after ~170 links, well inside
  // a 50-page crawl (1,000 links), and from then on every page counts as "disallowed by robots.txt".
  it('B1-RA05: a large but normal robots.txt never fails closed for a full 50-page crawl', () => {
    const rules = ['User-agent: *'];
    for (let i = 0; i < 300; i++) rules.push(`Disallow: /private-${i}/*.json$`, `Allow: /public-${i}/`);
    rules.push('Disallow: /admin');
    const r = parseRobots(rules.join('\n'));
    // portfolio.ts checks at most maxPages*20 links; maxPages is capped at 50.
    for (let i = 0; i < 1000; i++) {
      expect(r.isAllowed(`/projects/${'p'.repeat(150)}-${i}/index.html`)).toBe(true);
    }
    expect(r.isAllowed('/admin/x')).toBe(false);
  });

  // The rule cap keeps the first 1,000 distinct rules and silently drops the rest. A dropped
  // `Disallow` turns into "allowed": the crawler reads pages the site asked it not to (fail open),
  // while the comment above ROBOTS_WORK_BUDGET promises fail closed.
  it('B1-RA02: a Disallow rule beyond the 1,000-rule cap is still honoured (fail closed)', () => {
    const lines = ['User-agent: *'];
    for (let i = 0; i < MAX_ROBOTS_RULES; i++) lines.push(`Allow: /blog/${i}/`);
    lines.push('Disallow: /private/');
    const r = parseRobots(lines.join('\n'));
    expect(r.isAllowed('/private/cv.html')).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
describe('B1-A03 retest: legal suffixes in the dedupe key', () => {
  const job = (companyName: string) => ({ companyName, title: 'Software Developer', city: 'Toronto', province: 'ON' as const, remote: 'onsite' as const, location: 'Toronto, ON' });

  it.each([
    ['Geotab', 'Geotab Inc.'],
    ['Shopify', 'Shopify Ltd/Ltée'],
    ['Hootsuite Media', 'Hootsuite Media Inc'],
    ['Acme', 'Acme Co. Ltd.'],
    ['Kinaxis', 'KINAXIS CORP'],
    ['Wealthsimple', 'Wealthsimple Technologies ULC'.replace(' Technologies', '')],
  ])('%s == %s', (a, b) => {
    expect(dedupeHash(job(a))).toBe(dedupeHash(job(b)));
  });

  it.each([
    ['The Co-operators', 'The Co-operators Group'],
    ['Co-operators', 'Operators'],
    ['Inc. Labs', 'Labs'],
    ['Limited Brands', 'Brands'],
    ['Mountain Equipment Co-op', 'Mountain Equipment'],
    ['Company Ventures', 'Ventures'],
    ['Bell', 'Bell Canada'],
  ])('no false merge: %s != %s', (a, b) => {
    expect(dedupeHash(job(a))).not.toBe(dedupeHash(job(b)));
  });

  it('a name that is only legal words keeps them', () => {
    expect(dedupeCompanyKey('Inc')).toBe('inc');
    expect(dedupeCompanyKey('Company')).toBe('company');
  });
});

// ---------------------------------------------------------------------------------------------
describe('B1-A04 retest: multi-country remote with Canada', () => {
  it.each([
    'Remote US/Canada',
    'Remote - USA & Canada',
    'Remote USA or Canada',
    'Remote: USA, UK / Canada',
    'Remote, United States | Canada',
    'Remote US / Canada / Mexico',
  ])('%s → remote_ca', (s) => {
    expect(parseLocation(s)).toMatchObject({ canada: 'yes', remote: 'remote_ca' });
  });

  it.each([
    ['Remote US (Canada office later)', { canada: 'no', remote: 'unknown' }],
    ['Remote US; Canada excluded', { canada: 'no', remote: 'unknown' }],
    ['US Remote / Canada Onsite', { canada: 'yes', remote: 'onsite' }],
    ['Remote US / Toronto, ON', { canada: 'yes', city: 'Toronto', remote: 'unknown' }],
    ['Remote - US / Canada (Toronto office, hybrid)', { canada: 'yes', remote: 'hybrid' }],
    ['Hybrid US / Canada', { canada: 'yes', remote: 'unknown' }],
  ])('no false positive: %s', (s, expected) => {
    expect(parseLocation(s)).toMatchObject(expected);
  });

  // New with the fix: any foreign group with "remote" plus a bare "Canada" group gives remote_ca,
  // also when the remote keyword plainly belongs to the other country and Canada is listed first as
  // its own (unspecified) location. Before the fix these were `unknown` (the safe answer).
  it('B1-RA03: "Canada / Remote US" does not become remote_ca', () => {
    expect(parseLocation('Canada / Remote US').remote).not.toBe('remote_ca');
  });
});

// ---------------------------------------------------------------------------------------------
describe('B1-A05 retest: summary bullets', () => {
  const md = [
    '# Projects',
    '',
    '## Budget Tracker',
    '',
    'Tracks 100% of spend with C# & F#, saves $50/mo ~ 3x_faster {braces} ^caret \\backslash. See [repo](https://example.com/x).',
    '',
    '## Weather CLI',
    '',
    'Small CLI.',
    '',
    '- Has its own bullet',
    '',
  ].join('\n');

  it('re-importing the same file twice adds nothing and updates nothing', () => {
    const first = mergeCandidates([], parseTextFileCandidates({ fileName: 'side.md', content: enc(md) }));
    expect(first.result.added).toBe(4);
    const second = mergeCandidates(first.upserts, parseTextFileCandidates({ fileName: 'side.md', content: enc(md) }));
    expect(second.result).toMatchObject({ added: 0, updated: 0 });
    expect(second.upserts).toEqual([]);
  });

  it('adding real bullets later turns the summary into bullet 1 in place (no stale duplicate)', () => {
    const first = mergeCandidates([], parseTextFileCandidates({ fileName: 'side.md', content: enc(md) }));
    const edited = md.replace('See [repo](https://example.com/x).\n', 'See [repo](https://example.com/x).\n\n- Cut load time by 40%\n- Added CSV export\n');
    const second = mergeCandidates(first.upserts, parseTextFileCandidates({ fileName: 'side.md', content: enc(edited) }));
    const pool = new Map([...first.upserts, ...second.upserts].map((i) => [i.id, i]));
    const children = [...pool.values()].filter((i) => i.parentId === 'txt-side-budget-tracker');
    expect(children.map((c) => c.text).sort()).toEqual(['Added CSV export', 'Cut load time by 40%']);
  });

  it('the summary bullet renders LaTeX-escaped in the resume and the README/body stays out', () => {
    const tex = importTex(readResumeFixture('master.tex'));
    const out = parseTextFileCandidates({ fileName: 'side.md', content: enc(md) });
    const pool = [...tex.items, ...mergeCandidates(tex.items, out).upserts];
    const r = render(tex.template, pool, selectAll(tex.template, pool));
    expect(r.tex).toContain('Tracks 100\\% of spend with C\\# \\& F\\#');
    expect(r.tex).not.toContain('https://example.com/x)');
    expect(r.tex).toContain('Has its own bullet');
    expect(r.tex).not.toContain('Small CLI.');
  });

  it('summaryBullet strips invisible text and caps at 300 chars', () => {
    const parent = { id: 'gh-a-b', parentId: null, section: 'project' as const, text: '', fields: { title: 'b' }, source: { kind: 'github' as const, ref: 'a/b' }, locked: false, pinned: false, order: 0 };
    const b = summaryBullet(parent, `Hi\u{E0049}\u{E0047}‮ there ${'x'.repeat(400)}`)!;
    expect(b.text.startsWith('Hi there')).toBe(true);
    expect(b.text.length).toBeLessThanOrEqual(300);
    expect(summaryBullet(parent, '​\u{E0041}')).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
describe('B1-A07 retest: invisible characters', () => {
  it('strips tags, variation selectors, PUA (all planes), bidi and every Cf', () => {
    expect(cleanText('a\u{E0001}\u{E0041}\u{E007F}b️\u{E0100}c\u{F0000}\u{10FFFD}d‮⁦e­؜\u{1D173}f\u{110BD}g')).toBe('abcdefg');
  });

  it('keeps ordinary letters, accents, CJK, emoji and the Arabic/Hebrew script', () => {
    expect(cleanText('Café 東京 😀 مرحبا שלום ñ')).toBe('Café 東京 😀 مرحبا שלום ñ');
  });

  // Default-ignorable code points that are not Cf/Co/VS-block: rendered as nothing, still read by
  // tokenizers. Mongolian free variation selectors are "variation selectors" too (triage B1-A07).
  // Unassigned plane-14 code points (U+E0080–E00FF, U+E01F0–E0FFF) are reserved default-ignorables
  // next to the tag block. `\p{Default_Ignorable_Code_Point}` covers all of them.
  it('B1-RA04: other default-ignorable code points are stripped too', () => {
    const hidden = '᠋᠌᠍᠏͏ᅟᅠㅤﾠ឴឵\u{E0080}\u{E00FF}\u{E01F0}\u{E0FFF}';
    expect(cleanText(`a${hidden}b`)).toBe('ab');
  });
});
