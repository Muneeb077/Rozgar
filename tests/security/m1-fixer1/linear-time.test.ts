/**
 * M1 fix round 1 — every parser of untrusted input is linear: pathological input at the module's size
 * cap finishes in under 200 ms (B1-A01, B1-A02, B1-A08, B1-B01).
 */
import { describe, expect, it } from 'vitest';
import { loadAdjustedMs } from '../../helpers/perf';
import { looksLikeSpaShell } from '../../../src/main/ingest/portfolio';
import { atxHeadingText, MAX_TEXT_FILE_BYTES, parseTextFileCandidates } from '../../../src/main/ingest/textfile';
import { MAX_ROBOTS_CHARS, MAX_ROBOTS_PATH, MAX_ROBOTS_RULES, parseRobots, robotsMatch } from '../../../src/main/ingest/robots';
import { htmlToText, inlineText, MAX_HTML_INPUT_CHARS, stripTags } from '../../../src/main/pipeline/html';

const BUDGET_MS = 200;
/** Portfolio import cap (`PortfolioIngestOptions.maxBytes` default). */
const PORTFOLIO_MAX_BYTES = 3 * 1024 * 1024;

function timed(fn: () => unknown): number {
  fn(); // warm up the JIT on the same shape
  return loadAdjustedMs(fn);
}

const fill = (unit: string, chars: number) => unit.repeat(Math.floor(chars / unit.length));

describe('B1-A01: SPA-shell detection', () => {
  it.each([
    ['unclosed <div full of id=root', `<div ${fill('id=root ', PORTFOLIO_MAX_BYTES)}`],
    ['one closed <div with 3 MiB of id=root attributes', `<div ${fill('id=root ', PORTFOLIO_MAX_BYTES - 20)}>x`],
    ['many unclosed <div', fill('<div id=root ', PORTFOLIO_MAX_BYTES)],
    ['id followed by whitespace runs', `<div ${fill(`id${' '.repeat(500)}`, PORTFOLIO_MAX_BYTES)}>`],
  ])('%s at the 3 MiB cap', (_label, page) => {
    expect(timed(() => looksLikeSpaShell(page))).toBeLessThan(BUDGET_MS);
  });

  it('still recognises mount points and ignores pages with content', () => {
    expect(looksLikeSpaShell('<body><div id="root"></div><script src=x></script>')).toBe(true);
    expect(looksLikeSpaShell("<DIV class='a' ID='__next' >\n </div>")).toBe(true);
    expect(looksLikeSpaShell('<div id=app></div>')).toBe(true);
    expect(looksLikeSpaShell('<div id="root"><h1>Me</h1></div>')).toBe(false);
    expect(looksLikeSpaShell('<div data-id="root"></div><divider id=root></div>')).toBe(false);
    expect(looksLikeSpaShell('<div id="rooted"></div>')).toBe(false);
  });
});

describe('B1-A02: text-file headings', () => {
  it('a 1 MiB file of `# a<spaces>x` lines parses in time', () => {
    const line = `# a${' '.repeat(4990)}x\n`;
    const content = fill(line, MAX_TEXT_FILE_BYTES);
    expect(timed(() => parseTextFileCandidates({ content, fileName: 'notes.md' }))).toBeLessThan(BUDGET_MS);
    expect(timed(() => parseTextFileCandidates({ content, fileName: 'notes.txt' }))).toBeLessThan(BUDGET_MS);
  });

  it('a 1 MiB file of closing-hash runs parses in time', () => {
    const content = fill(`# a${' #'.repeat(2400)}\n`, MAX_TEXT_FILE_BYTES);
    expect(timed(() => parseTextFileCandidates({ content, fileName: 'notes.md' }))).toBeLessThan(BUDGET_MS);
  });

  it('keeps the ATX heading semantics', () => {
    expect(atxHeadingText('## Weather App ##')).toBe('Weather App');
    expect(atxHeadingText('   # Title   ')).toBe('Title');
    expect(atxHeadingText('# C#')).toBe('C#');
    expect(atxHeadingText('# ###')).toBe('###');
    expect(atxHeadingText('#Title')).toBeNull();
    expect(atxHeadingText('    # code')).toBeNull();
    expect(atxHeadingText('####### seven')).toBeNull();
  });
});

describe('B1-A08: robots.txt', () => {
  const longPath = (i: number) => `/${'a'.repeat(MAX_ROBOTS_PATH - 10)}${i}`;

  it('a 512 KiB robots.txt of wildcard rules, checked against 160 long links, stays in time', () => {
    let n = 0;
    const lines: string[] = ['User-agent: *'];
    let size = lines[0]!.length;
    while (size < MAX_ROBOTS_CHARS - 600) {
      const l = `Disallow: /*a*a*a*a*a*${n++}b`;
      lines.push(l);
      size += l.length + 1;
    }
    lines.push(`Disallow: /${'*a'.repeat(240)}`);
    const text = lines.join('\n');
    const ms = timed(() => {
      const r = parseRobots(text);
      for (let i = 0; i < 160; i++) r.isAllowed(longPath(i));
    });
    expect(ms).toBeLessThan(BUDGET_MS);
  });

  it('rules beyond the old cap are kept (B1-RA02) and paths over the cap are refused (fail closed)', () => {
    const rules = Array.from({ length: MAX_ROBOTS_RULES + 50 }, (_, i) => `Disallow: /r${i}x`).join('\n');
    const r = parseRobots(`User-agent: *\n${rules}\n`);
    expect(r.isAllowed('/r1x')).toBe(false);
    expect(r.isAllowed(`/r${MAX_ROBOTS_RULES + 10}x`)).toBe(false);
    expect(r.isAllowed(`/${'x'.repeat(MAX_ROBOTS_PATH)}`)).toBe(false);
  });

  it('keeps glob semantics', () => {
    expect(robotsMatch('/a*b*c$', '/a123b456c')).toBe(true);
    expect(robotsMatch('/a*b*c$', '/a123b456cd')).toBe(false);
    expect(robotsMatch('/a*c$', '/ac')).toBe(true);
    expect(robotsMatch('/a*ac$', '/ac')).toBe(false);
    expect(robotsMatch('/*.pdf$', '/files/x.pdf')).toBe(true);
    expect(robotsMatch('/x*', '/x')).toBe(true);
    expect(robotsMatch('/x$', '/x')).toBe(true);
    expect(robotsMatch('/x$', '/xy')).toBe(false);
    expect(robotsMatch('/p*q', '/pzzqzz')).toBe(true);
    expect(robotsMatch('/*a*a*a*a*a*b', `/${'a'.repeat(1500)}`)).toBe(false);
  });
});

describe('B1-B01: htmlToText / inlineText', () => {
  it.each([
    ['nested unterminated tags', fill('<a', MAX_HTML_INPUT_CHARS / 2) + fill('>', MAX_HTML_INPUT_CHARS / 2)],
    ['tag openers only', fill('<a', MAX_HTML_INPUT_CHARS)],
    ['split tags that reassemble', fill('<<b>a>', MAX_HTML_INPUT_CHARS)],
    ['invalid openers and closers', fill('< >', MAX_HTML_INPUT_CHARS)],
    ['escaped nested tags', fill('&lt;a', MAX_HTML_INPUT_CHARS / 2) + fill('&gt;', MAX_HTML_INPUT_CHARS / 2)],
  ])('%s at the 1 MB input cap', (_label, input) => {
    expect(timed(() => htmlToText(input))).toBeLessThan(BUDGET_MS);
  });

  it('inlineText on four 20,000-char hostile fields', () => {
    const field = fill('<b', 10_000) + fill('>', 10_000);
    expect(
      timed(() => {
        for (let i = 0; i < 4; i++) inlineText(field);
      }),
    ).toBeLessThan(BUDGET_MS);
  });

  it('stripTags removes tags until none is left, like the repeated regex did', () => {
    const reference = (input: string) => {
      let s = input;
      let prev: string;
      do {
        prev = s;
        s = s.replace(/<[a-zA-Z/!?][^<>]*>/g, '');
      } while (s !== prev);
      return s;
    };
    const cases = ['<a<a<a>>>x', '<<b>a>y', '<scr<b>ipt>z', '< >a<>b', '<a <b>c', '<b>>', 'a<1>b', '<a\n href=x>t</a>', '<!-- x -->', '<?xml?>t'];
    for (const c of cases) expect(stripTags(c), c).toBe(reference(c));
    // Random fuzz over a tiny alphabet.
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const alphabet = ['<', '>', 'a', '/', ' ', '!', '1'];
    for (let n = 0; n < 3000; n++) {
      const s = Array.from({ length: 1 + Math.floor(rnd() * 14) }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join('');
      expect(stripTags(s), JSON.stringify(s)).toBe(reference(s));
    }
  });
});
