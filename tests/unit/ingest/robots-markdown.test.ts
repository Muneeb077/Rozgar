import { describe, expect, it } from 'vitest';
import { expectElapsedWithin } from '../../helpers/perf';
import { markdownToText, parseRobots, robotsMatch } from '../../../src/main/ingest';
import { fixture } from './helpers';

describe('robots.txt', () => {
  it('applies the * group with longest-match and Allow on ties', () => {
    const r = parseRobots(fixture('portfolio/robots.txt'));
    expect(r.isAllowed('/')).toBe(true);
    expect(r.isAllowed('/projects/a.html')).toBe(true);
    expect(r.isAllowed('/private/notes.html')).toBe(false);
    expect(r.isAllowed('/private/public-1.html')).toBe(true);
    expect(r.isAllowed('/private/public-1.html?x')).toBe(false);
    expect(r.isAllowed('/robots.txt')).toBe(true);
  });

  it('prefers a group naming rozgar over *', () => {
    const r = parseRobots('User-agent: *\nDisallow: /\n\nUser-agent: Rozgar\nDisallow: /secret\n');
    expect(r.isAllowed('/')).toBe(true);
    expect(r.isAllowed('/secret/x')).toBe(false);
  });

  it('treats an empty Disallow as allow-all and ignores junk', () => {
    expect(parseRobots('User-agent: *\nDisallow:\n').isAllowed('/a')).toBe(true);
    expect(parseRobots('garbage\n<html>\n').isAllowed('/a')).toBe(true);
    expect(parseRobots('Disallow: /\n').isAllowed('/a')).toBe(true); // rule outside any group
  });

  it('handles shared groups (several User-agent lines)', () => {
    const r = parseRobots('User-agent: a\nUser-agent: *\nDisallow: /x\n');
    expect(r.isAllowed('/x')).toBe(false);
  });

  it('matches wildcards without catastrophic backtracking', () => {
    expect(robotsMatch('/a*b*c$', '/a123b456c')).toBe(true);
    expect(robotsMatch('/a*b*c$', '/a123b456cd')).toBe(false);
    expect(robotsMatch('/*.pdf$', '/files/x.pdf')).toBe(true);
    expect(robotsMatch('/p', '/path')).toBe(true);
    const evil = `/${'*a'.repeat(250)}$`;
    const t = performance.now();
    expect(robotsMatch(evil, `/${'a'.repeat(2000)}b`)).toBe(false);
    expectElapsedWithin(t, 500);
  });
});

describe('markdownToText', () => {
  it('removes Markdown syntax but keeps prose', () => {
    const md = [
      '# Title #',
      '[![build](https://img.shields.io/x.svg)](https://ci.example.com)',
      '',
      'Some **bold**, *em*, `code` and [a link](https://example.com) and ~~gone~~.',
      '> quoted',
      '1. first',
      '- [x] done',
      '| a | b |',
      '|---|---|',
      '| 1 | 2 |',
      '```js',
      'const secret = 1;',
      '```',
      '<details><summary>More</summary><script>alert(1)</script>Hidden detail</details>',
      '[ref]: https://example.com',
      'snake_case_name stays',
    ].join('\n');
    expect(markdownToText(md)).toBe(
      [
        'Title',
        '',
        'Some bold, em, code and a link and gone.',
        'quoted',
        '- first',
        '- done',
        'a | b',
        '1 | 2',
        '',
        'More',
        'Hidden detail',
        '',
        'snake_case_name stays',
      ].join('\n'),
    );
  });

  it('caps output length', () => {
    expect(markdownToText('word '.repeat(10_000), 100).length).toBeLessThanOrEqual(100);
  });
});
