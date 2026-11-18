/**
 * Cover-letter PDF (M3-0b, SYSTEM_DESIGN §3.2): the assembled letter (`assembleLetter`, plain text)
 * in a small fixed LaTeX layout under the master resume's own preamble and title block, so the
 * letter carries the same contact header as the resume.
 *
 * The only raw LaTeX here is the user's template (preamble, header, closing) and the fixed commands
 * written in this file. Every character of the letter goes through `escapeLatex` (no markup at all:
 * the letter is plain text, never AI-edited TeX). Hyphenation is off inside the letter so every word
 * reaches the ATS whole.
 */
import type { ContentItem } from '../../shared/contracts/content';
import type { LetterExpectations } from './ats';
import { escapeLatex, type EscapeWarn } from './latex-escape';
import { renderHeader } from './renderer';
import type { ResumeTemplate } from './template';

/** Cap of letter paragraphs and characters (the contract allows 20 000 characters). */
const MAX_PARAGRAPHS = 40;
const MAX_CHARS = 20_000;

export interface LetterRenderOptions {
  /** Date line, e.g. "November 17, 2026"; omitted when empty. Default: today in en-CA long form. */
  date?: string;
}

export interface LetterRenderResult {
  tex: string;
  warnings: string[];
  expectations: LetterExpectations;
}

/** Paragraphs (blank-line separated) of a plain-text letter, each a list of lines. */
export function letterParagraphs(letter: string): string[][] {
  return letter
    .slice(0, MAX_CHARS)
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((p) =>
      p
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l !== ''),
    )
    .filter((p) => p.length > 0)
    .slice(0, MAX_PARAGRAPHS);
}

export function formatLetterDate(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: 'long', day: 'numeric' }).format(d);
}

/** A line break inside a letter paragraph (B3-B04). */
const LINE_BREAK = '\\\\{}\n';

export function renderLetter(
  template: ResumeTemplate,
  pool: readonly ContentItem[],
  letter: string,
  options: LetterRenderOptions = {},
): LetterRenderResult {
  const warnings: string[] = [];
  const warn: EscapeWarn = (m) => {
    if (!warnings.includes(m)) warnings.push(m);
  };
  const header = renderHeader(template, pool, warn);
  const date = options.date ?? formatLetterDate(new Date());
  const paragraphs = letterParagraphs(letter);
  const blocks = [...(date.trim() !== '' ? [[date.trim()]] : []), ...paragraphs];
  // B3-B04: each line break is `\\{}`: the empty group ends `\\`'s look-ahead, so a following line
  // that starts with `*` or `[` is text, never the star form or an optional argument.
  const body = blocks.map((lines) => `${lines.map((l) => escapeLatex(l, warn)).join(LINE_BREAK)}\\par\n`).join('');
  const tex =
    template.preamble +
    header.tex +
    '\n\\par\\vspace{14pt}\n' +
    '{\\setlength{\\parindent}{0pt}\\setlength{\\parskip}{10pt}\\raggedright\\hyphenpenalty=10000\\exhyphenpenalty=10000\n' +
    body +
    '}\n' +
    template.closing;
  return {
    tex,
    warnings,
    expectations: { contact: header.contact, paragraphs: blocks.map((lines) => lines.join(' ')) },
  };
}
