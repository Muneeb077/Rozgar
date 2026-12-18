/**
 * M5 Fixer S — B5-B04 (raw-text elements and quoted `<` / `>` in start tags) and B5-B05 (bidi controls)
 * in the careers-page extractor, beyond Tester B's cases.
 */
import { describe, expect, it } from 'vitest';
import { cleanLine, extractPage } from '../../../src/main/watcher/extract';
import { expectWithinBudget } from '../../helpers/perf';

const URL0 = 'https://acme.example/careers';
const lines = (html: string) => extractPage(html, URL0).lines;

describe('B5-B04: start tags are read like a browser reads them', () => {
  it('`<` / `>` inside a quoted attribute do not end or break the tag', () => {
    expect(lines('<button onclick="if(a<b && c>d) go()">Apply Software Engineer</button>')).toEqual(['Apply Software Engineer']);
    expect(lines("<p title='x > y'>Backend Developer</p>")).toEqual(['Backend Developer']);
    expect(lines('<p data-x = "<script>">Backend Developer</p><style data-y="<">.Leaked{}</style>')).toEqual(['Backend Developer']);
  });

  it('script / style / iframe / textarea with a trailing slash still hide their content', () => {
    for (const tag of ['script', 'style', 'iframe', 'textarea', 'title', 'noscript']) {
      expect(lines(`<p>Visible Developer</p><${tag} / >Leaked Engineer</${tag}><p>After Developer</p>`), tag).toEqual(['Visible Developer', 'After Developer']);
    }
    // Upper case and attributes too.
    expect(lines('<p>Visible Developer</p><SCRIPT type="module"/>Leaked()</SCRIPT>')).toEqual(['Visible Developer']);
  });

  it('a self-closing svg is still empty (foreign elements may self-close)', () => {
    expect(lines('<p>Before Developer</p><svg viewBox="0 0 1 1"/><p>After Developer</p>')).toEqual(['Before Developer', 'After Developer']);
  });

  it('iframe srcdoc markup never becomes lines, with either quote', () => {
    expect(lines(`<p>Visible Developer</p><iframe srcdoc='<h1>Leaked Engineer</h1>'></iframe>`)).toEqual(['Visible Developer']);
  });

  it('an unclosed quote at the end of input drops only the broken tag', () => {
    expect(lines('<p>Visible Developer</p><a href="https://x.example/>Leaked Engineer')).toEqual(['Visible Developer']);
  });

  it('stray `<` in text is still text', () => {
    expect(lines('<p>Salary 5 < 7 for Engineers</p>')).toEqual(['Salary 5 < 7 for Engineers']);
  });

  it('stays linear on hostile tags: many unclosed quotes, quotes full of `<`, `=` runs', () => {
    const cases = [
      '<a x="'.repeat(200_000),
      `<p x="${'<'.repeat(1_000_000)}">y</p>`,
      `<p ${'= '.repeat(500_000)}>z</p>`,
      `<a x='${"<a y='".repeat(150_000)}`,
    ];
    for (const html of cases) expectWithinBudget(() => extractPage(html, URL0), 1500);
  });
});

describe('B5-B05: bidi controls never reach a line', () => {
  it('raw and entity-encoded bidi controls are removed', () => {
    expect(cleanLine('Senior ‮reenigne‬ Developer')).toBe('Senior reenigne Developer');
    expect(cleanLine('Senior &#x202E;reenigne&#8236; Dev&rlm;eloper &lrm;⁦x⁩؜')).toBe('Senior reenigne Developer x');
  });

  it('C1 controls are removed too', () => {
    expect(cleanLine('Senior\u0085Developer\u009b31m')).toBe('Senior Developer 31m');
  });
});
