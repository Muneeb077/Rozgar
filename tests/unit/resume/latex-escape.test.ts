import { describe, expect, it } from 'vitest';
import { escapeLatex, latexUrl, renderInline, stripMarkup } from '../../../src/main/resume/latex-escape';

/** No backslash in the output except the ones the escaper itself writes. */
const ALLOWED_COMMANDS =
  /\\(textbackslash|textasciicircum|textasciitilde|textless|textgreater|textbar|textbf|ldots|textbullet|textperiodcentered|textcopyright|textregistered|texttrademark|textdegree|pounds|ss|ae|AE|oe|OE|o|O|l|L|i|j|S|P)\{\}|\\[{}$&#%]|\\ttfamily\\char(94|95|126)|\\['`^~=".uvcHkr]\{|\\textbf\{/g;

describe('escapeLatex', () => {
  it.each([
    ['\\', '\\textbackslash{}'],
    ['{', '\\{'],
    ['}', '\\}'],
    ['$', '\\$'],
    ['&', '\\&'],
    ['#', '\\#'],
    ['^', '{\\ttfamily\\char94}'],
    ['_', '{\\ttfamily\\char95}'],
    ['~', '{\\ttfamily\\char126}'],
    ['%', '\\%'],
    ['<', '\\textless{}'],
    ['>', '\\textgreater{}'],
    ['|', '\\textbar{}'],
    ['[', '{[}'],
    [']', '{]}'],
  ])('escapes %s', (input, out) => {
    expect(escapeLatex(input)).toBe(out);
  });

  it('turns hostile TeX into inert text', () => {
    const hostile = [
      '\\write18{rm -rf ~}',
      '\\immediate\\write18{touch /tmp/x}',
      '\\input{/etc/passwd}',
      '\\catcode`\\^^5c=0',
      '^^5cinput{/etc/passwd}',
      '\\def\\x{\\x}\\x',
      '}}}\\end{document}{{',
      '\\openout1=/tmp/y',
      '#1 $$ % comment',
    ];
    for (const h of hostile) {
      const out = escapeLatex(h);
      // Every backslash in the output belongs to an escape the escaper wrote.
      expect(out.replace(ALLOWED_COMMANDS, '')).not.toMatch(/\\/);
      // Braces only appear escaped or as the `{}` / `{[}` terminators the escaper writes.
      expect(out.replace(/\{\\ttfamily\\char\d+\}/g, '').replace(/\\[{}]/g, '').replace(/\{\}|\{\[\}|\{\]\}|\{`\}/g, '').replace(/\\[a-zA-Z'`^~=".]+\{[^{}]*\}/g, '')).not.toMatch(/[{}]/);
      expect(out).not.toMatch(/\^\^/);
      expect(out).not.toMatch(/(^|[^\\])%/);
    }
  });

  it('removes control characters, bidi overrides and private-use glyphs', () => {
    const warns: string[] = [];
    expect(escapeLatex('a\u0000b\u0007c\u001bd\u202Ee\u2066f\uE000g\u0001h\u0002', (m) => warns.push(m))).toBe('abcdefgh');
    expect(warns.some((w) => w.includes('U+E000'))).toBe(true);
  });

  it('collapses whitespace and newlines', () => {
    expect(escapeLatex('a\n\n  b\tc\u00A0d')).toBe('a b c d');
  });

  it('keeps literal hyphen runs from becoming dashes', () => {
    expect(escapeLatex('a--b')).toBe('a-{}-b');
    expect(escapeLatex('2–8 — x')).toBe('2--8 --- x');
  });

  it('spells typographic and accented characters in ASCII LaTeX', () => {
    expect(escapeLatex('Dean’s “List”')).toBe("Dean's ``List''");
    expect(escapeLatex('Montréal Zürich naïve')).toBe("Montr\\'{e}al Z\\\"{u}rich na\\\"{\\i{}}ve");
    expect(escapeLatex('Straße')).toBe('Stra\\ss{}e');
  });

  it('replaces characters LaTeX cannot typeset with ? and warns', () => {
    const warns: string[] = [];
    expect(escapeLatex('a😀b中', (m) => warns.push(m))).toBe('a?b?');
    expect(warns).toHaveLength(2);
  });
});

describe('renderInline', () => {
  it('turns **bold** into \\textbf and escapes inside', () => {
    expect(renderInline('Built **C++** tests, **100%** coverage')).toBe('Built \\textbf{C++} tests, \\textbf{100\\%} coverage');
  });

  it('keeps an unpaired ** literal', () => {
    expect(renderInline('a ** b')).toBe('a ** b');
    expect(renderInline('**x** and ** y')).toBe('\\textbf{x} and ** y');
  });

  it('cannot smuggle commands through bold', () => {
    expect(renderInline('**\\input{/etc/passwd}**')).toBe('\\textbf{\\textbackslash{}input\\{/etc/passwd\\}}');
  });

  it('stripMarkup removes markers', () => {
    expect(stripMarkup('**a** b')).toBe('a b');
  });
});

describe('latexUrl', () => {
  it('accepts https, http and mailto', () => {
    expect(latexUrl('https://github.com/x')).toBe('https://github.com/x');
    expect(latexUrl('mailto:a@b.com')).toBe('mailto:a@b.com');
  });

  it('rejects other schemes and credentials', () => {
    expect(latexUrl('javascript:alert(1)')).toBeNull();
    expect(latexUrl('file:///etc/passwd')).toBeNull();
    expect(latexUrl('https://u:p@x.com/')).toBeNull();
    expect(latexUrl('not a url')).toBeNull();
  });

  it('percent-encodes everything outside a safe set and escapes % and #', () => {
    const out = latexUrl('https://x.com/a b}{\\write18&q=1~#frag')!;
    expect(out).toBe('https://x.com/a\\%20b\\%7D\\%7B/write18\\%26q=1\\%7E\\#frag');
    expect(out.replace(/\\[%#]/g, '')).not.toMatch(/[\\{}&~]/);
  });
});
