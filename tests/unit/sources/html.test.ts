import { describe, expect, it } from 'vitest';
import { expectElapsedWithin } from '../../helpers/perf';
import { decodeEntities, htmlToText, inlineText, MAX_TEXT_OUTPUT_CHARS } from '../../../src/main/pipeline/html';

/** Nothing that a browser could treat as markup may survive. */
function assertNoMarkup(text: string) {
  expect(text).not.toMatch(/<[a-zA-Z/!?]/);
  expect(text.toLowerCase()).not.toContain('<script');
  expect(text.toLowerCase()).not.toContain('<iframe');
}

describe('htmlToText', () => {
  it('keeps paragraphs and list items as lines', () => {
    expect(htmlToText('<h2>About</h2><p>We build <b>things</b>.</p><ul><li>One</li><li>Two</li></ul>')).toBe(
      'About\n\nWe build things.\n\n- One\n- Two',
    );
  });

  it('decodes entity-escaped HTML (Greenhouse content)', () => {
    expect(htmlToText('&lt;p&gt;Hello &amp;amp; welcome&lt;/p&gt;&lt;p&gt;We&#39;re hiring&lt;/p&gt;')).toBe(
      'Hello & welcome\n\nWe’re hiring'.replace('’', "'"),
    );
  });

  it.each([
    ['<script>alert(1)</script>ok', 'ok'],
    ['<SCRIPT type="text/javascript">alert(1)</SCRIPT >ok', 'ok'],
    ['<iframe src="https://evil.example">inside</iframe>ok', 'ok'],
    ['<style>p{display:none}</style>ok', 'ok'],
    ['<noscript><img src=x></noscript>ok', 'ok'],
    ['<template><p>hidden</p></template>ok', 'ok'],
    ['<object data="x">fallback</object>ok', 'ok'],
    ['<svg onload=alert(1)><text>t</text></svg>ok', 'ok'],
    ['<!-- <script>alert(1)</script> -->ok', 'ok'],
    ['<p onclick="alert(1)">ok</p>', 'ok'],
    ['<a href="javascript:alert(1)">ok</a>', 'ok'],
    ['<img src=x onerror=alert(1)>ok', 'ok'],
    ['<scr<script>x</script>ipt>alert(1)</script>ok', 'ok'],
    ['&lt;script&gt;alert(1)&lt;/script&gt;ok', 'ok'],
    ['&amp;lt;script&amp;gt;alert(1)&amp;lt;/script&amp;gt;ok', 'ok'],
    ['<<script>script>alert(1)<</script>/script>ok', 'ok'],
  ])('removes active content: %s', (input, expected) => {
    const out = htmlToText(input);
    assertNoMarkup(out);
    expect(out).toBe(expected);
    expect(out).not.toContain('alert');
  });

  it('an unclosed <script> swallows the rest', () => {
    expect(htmlToText('<p>before</p><script>alert(1)<p>after</p>')).toBe('before');
  });

  it('neutralizes leftover tag-like text', () => {
    const out = htmlToText('a <b');
    assertNoMarkup(out);
    expect(htmlToText('salary < 5 and x > 3')).toBe('salary < 5 and x > 3');
  });

  it('decodes numeric entities and rejects invalid code points', () => {
    expect(decodeEntities('&#233;&#xE9;&eacute;&nbsp;&#0;&#xD800;&#x110000;&bogus;')).toBe('ééé ���&bogus;');
  });

  it('removes control characters and collapses whitespace', () => {
    expect(htmlToText('a\u0000b\u0007\r\n\r\n\r\n\r\nc   d​')).toBe('ab\n\nc d');
  });

  it('caps huge descriptions quickly (linear time)', () => {
    const huge = '<p>' + 'x'.repeat(5_000_000) + '</p>';
    const t0 = performance.now();
    const out = htmlToText(huge);
    expect(out.length).toBeLessThanOrEqual(MAX_TEXT_OUTPUT_CHARS);
    expectElapsedWithin(t0, 2000);
  });

  it('pathological unclosed tags do not blow up', () => {
    const t0 = performance.now();
    const out = htmlToText('<a'.repeat(200_000) + '<script'.repeat(50_000));
    assertNoMarkup(out);
    expectElapsedWithin(t0, 3000);
  });

  it('inlineText makes one bounded line', () => {
    expect(inlineText('  Senior\n<b>Engineer</b>\t ', 300)).toBe('Senior Engineer');
    expect(inlineText('x'.repeat(1000), 300)).toHaveLength(300);
    expect(inlineText(null)).toBe('');
  });
});
