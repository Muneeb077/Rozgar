/**
 * M5-3 text extraction: what a careers page turns into (the lines the watcher compares) and the board
 * hint, over synthetic fixtures: a plain page, a WordPress page, a JavaScript shell, a Greenhouse
 * embed, a cookie banner and relative dates.
 */
import { describe, expect, it } from 'vitest';
import {
  cleanLine,
  extractPage,
  isDateOrNumberOnly,
  looksLikeJavaScriptShell,
  MAX_PAGE_LINES,
  stripRelativeDates,
  toSuggestion,
  visibleText,
} from '../../../src/main/watcher/extract';
import { datedPage, page } from './helpers';

const BASE = 'https://careers.example.com/jobs';

describe('extractPage: plain careers page', () => {
  const { lines, suggestion } = extractPage(page('plain-careers.html'), BASE);

  it('keeps headings, paragraphs and the job links', () => {
    expect(lines).toContain('Careers at Northwind');
    expect(lines).toContain('Senior Backend Developer');
    expect(lines).toContain('Senior Backend Developer · Calgary, AB');
    expect(lines).toContain('Accounts Payable Clerk');
    expect(lines).toContain('Flexible hours & hybrid work');
  });

  it('drops script, style, title, header, nav and footer', () => {
    const all = lines.join('\n');
    expect(all).not.toMatch(/Hidden Engineer|font-family|About us|Products|Privacy policy|©/);
    expect(lines).not.toContain('Careers | Northwind Synthetic Ltd.');
  });

  it('has no board hint and is not a JavaScript shell', () => {
    expect(suggestion).toBeNull();
    expect(looksLikeJavaScriptShell(lines)).toBe(false);
  });

  it('deduplicates lines', () => {
    expect(new Set(lines).size).toBe(lines.length);
  });
});

describe('extractPage: WordPress page', () => {
  const { lines, suggestion } = extractPage(page('wordpress.html'), 'https://prairie.example.com/join-us/');

  it('reads the entry content, the role headings and decodes entities', () => {
    expect(lines).toContain('Full-Stack Developer (Winnipeg, MB)');
    expect(lines).toContain('Customer Service Representative');
    expect(lines).toContain('Current Opportunities');
  });

  it('keeps the page although the body class mentions cookies, and drops the cookie bar', () => {
    expect(lines.join('\n')).not.toMatch(/uses cookies|Accept|JSON-LD|Privacy Policy/);
    expect(lines.length).toBeGreaterThan(10);
  });

  it('drops the relative-date lines ("Posted 3 days ago")', () => {
    expect(lines.join('\n')).not.toMatch(/ago|Posted/);
  });

  it('finds no board in stylesheet or script links of its own host', () => {
    expect(suggestion).toBeNull();
  });
});

describe('extractPage: JavaScript shell', () => {
  it('is flagged as a JavaScript shell (fewer than 15 lines, none about jobs)', () => {
    const { lines, suggestion } = extractPage(page('js-shell.html'), BASE);
    expect(lines.join('\n')).not.toMatch(/enable JavaScript/);
    expect(lines.length).toBeLessThan(15);
    expect(looksLikeJavaScriptShell(lines)).toBe(true);
    expect(suggestion).toBeNull();
  });

  it('a long page without any job words is a shell too; one with them is not', () => {
    const filler = Array.from({ length: 20 }, (_, i) => `Feature number ${i + 1} of our product`);
    expect(looksLikeJavaScriptShell(filler)).toBe(true);
    expect(looksLikeJavaScriptShell([...filler, 'Open positions'])).toBe(false);
  });
});

describe('extractPage: Greenhouse embed', () => {
  it('suggests the embedded board from the script / iframe src, and never reads iframe content', () => {
    const { lines, suggestion } = extractPage(page('greenhouse-embed.html'), 'https://maple.example.com/careers');
    expect(suggestion).toEqual({ atsType: 'greenhouse', slug: 'mapleanalytics', ref: null });
    expect(lines.join('\n')).not.toMatch(/inside the iframe/);
    expect(lines).toContain('Work with us');
  });

  it('finds Lever and Ashby links too, and ignores relative or unrelated links', () => {
    expect(extractPage('<a href="/jobs">Jobs</a><a href="https://jobs.lever.co/acme/123">Apply</a>', BASE).suggestion).toEqual({ atsType: 'lever', slug: 'acme', ref: null });
    expect(extractPage("<a href='https://jobs.ashbyhq.com/acme'>x</a>", BASE).suggestion).toEqual({ atsType: 'ashby', slug: 'acme', ref: null });
    expect(extractPage('<a href="https://greenhouse.io.evil.example/acme">x</a>', BASE).suggestion).toBeNull();
    expect(extractPage('<a href="javascript:alert(1)">x</a>', BASE).suggestion).toBeNull();
  });
});

describe('extractPage: cookie banner', () => {
  const { lines } = extractPage(page('cookie-banner.html'), BASE);

  it('drops elements whose class or id contains cookie, consent or banner', () => {
    const all = lines.join('\n');
    expect(all).not.toMatch(/cookies|Accept all|consent manager|Developer Week/);
  });

  it('keeps the body (class has-cookie-banner) and table rows as lines', () => {
    expect(lines).toContain('Jobs at Harbour Logistics');
    expect(lines).toContain('IT Support Analyst Halifax, NS');
    expect(lines).toContain('Dispatcher Dartmouth, NS');
  });
});

describe('relative dates', () => {
  it('a re-dated posting gives the same lines', () => {
    const before = extractPage(datedPage({ a: '2 days ago', b: 'today', c: '3 days ago', date: 'December 3, 2026' }), BASE).lines;
    const after = extractPage(datedPage({ a: '9 days ago', b: 'yesterday', c: '30+ days ago', date: 'Dec 10, 2026' }), BASE).lines;
    expect(after).toEqual(before);
    expect(before).toEqual(['Open jobs', 'QA Automation Specialist', 'Payroll Coordinator']);
    expect(before.join('\n')).not.toMatch(/ago|2026|^12$/m);
  });

  it('strips English and French relative fragments', () => {
    expect(stripRelativeDates('Developer posted 3 days ago').trim()).toBe('Developer');
    expect(stripRelativeDates('Developer, Posted an hour ago').trim()).toBe('Developer,');
    expect(stripRelativeDates('Analyste il y a 2 jours').trim()).toBe('Analyste');
    expect(stripRelativeDates('Engineer posted on Dec 3, 2026').trim()).toBe('Engineer');
    expect(stripRelativeDates('Engineer updated 2026-12-03').trim()).toBe('Engineer');
  });

  it('date-only and number-only lines are dropped', () => {
    for (const l of ['12', 'December 3, 2026', '2026-12-03', '12/03/2026', 'Mon, Dec 3', '3 days', '10:30 am', '— 4 —']) {
      expect(isDateOrNumberOnly(l), l).toBe(true);
    }
    for (const l of ['Developer', 'May Engineer', 'Senior IT Analyst 2']) expect(isDateOrNumberOnly(l), l).toBe(false);
  });
});

describe('cleanLine', () => {
  it('keeps 3..200 chars, collapses whitespace, decodes entities, NFKC', () => {
    expect(cleanLine('  Senior\t  Developer  ')).toBe('Senior Developer');
    expect(cleanLine('R&amp;D Engineer')).toBe('R&D Engineer');
    expect(cleanLine('ｆｕｌｌ ｓｔａｃｋ')).toBe('full stack');
    expect(cleanLine('ab')).toBeNull();
    expect(cleanLine('x'.repeat(201))).toBeNull();
    expect(cleanLine('x'.repeat(200))).toBe('x'.repeat(200));
    expect(cleanLine('• Data Analyst')).toBe('Data Analyst');
  });
});

describe('limits', () => {
  it('caps the lines at 3,000', () => {
    const html = Array.from({ length: 4000 }, (_, i) => `<p>Unique role number ${i} here</p>`).join('');
    expect(extractPage(html, BASE).lines).toHaveLength(MAX_PAGE_LINES);
  });

  it('an unclosed script swallows the rest; stray < stays text', () => {
    expect(visibleText('<p>Before</p><script>var x = "<p>after</p>"').text).not.toMatch(/after/);
    expect(visibleText('<p>a < b and c > d</p>').text).toContain('a < b and c > d');
  });

  it('nested dropped elements are counted, so text after them survives', () => {
    const { text } = visibleText('<nav><nav><a>inner</a></nav><a>outer</a></nav><p>Visible after nav</p>');
    expect(text).toContain('Visible after nav');
    expect(text).not.toMatch(/inner|outer/);
  });
});

describe('toSuggestion', () => {
  it('accepts only polled ATS types with a valid slug (and ref when given)', () => {
    expect(toSuggestion({ atsType: 'greenhouse', slug: 'Acme' })).toEqual({ atsType: 'greenhouse', slug: 'acme', ref: null });
    expect(toSuggestion({ atsType: 'workday', slug: 'acme.wd3.careers', boardRef: 'Careers' })).toEqual({ atsType: 'workday', slug: 'acme.wd3.careers', ref: 'Careers' });
    expect(toSuggestion({ atsType: 'other', slug: 'acme' })).toBeNull();
    expect(toSuggestion({ atsType: 'lever', slug: '../x' })).toBeNull();
    expect(toSuggestion({ atsType: 'workday', slug: 'acme.wd3.careers', boardRef: 'bad ref!' })).toBeNull();
    expect(toSuggestion(null)).toBeNull();
  });
});
