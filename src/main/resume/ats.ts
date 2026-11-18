/**
 * ATS checker (SYSTEM_DESIGN §2 "ATS checker"). Reads the compiled PDF back with pdf.js and checks
 * what an applicant tracking system would see. A PDF with `passed: false` must not be used.
 *
 * Checks: `single_page`, `text_extractable`, `no_images`, `contact_line`, `headings_in_order`,
 * `no_icon_glyphs`, `no_split_words`, `skills_verbatim`, `reading_order`.
 */
import type { AtsCheck, AtsReport } from '../../shared/contracts/tailoring';
import { extractPdfTextOffThread } from './pdf-host';
import { PdfTextError, type ExtractOptions, type PdfLine, type PdfText } from './pdf-text';
import type { AtsExpectations } from './renderer';

export type { AtsExpectations } from './renderer';

/** NFKC (splits ligatures), straight quotes, ASCII dashes, single spaces. */
export function normalizeText(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/[\s\u00A0]+/g, ' ')
    .trim();
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const PHONE = /(?:\+?\d[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}/;
const CITY = /[A-Z][A-Za-z.' -]+, ?(AB|BC|MB|NB|NL|NS|NT|NU|ON|PE|QC|SK|YT|[A-Z]{2})\b/;

/** Icon fonts and symbol code points an ATS can't read. */
const ICON_FONT = /awesome|fontawesome|academicons|dingbat|zapf|wingding|webdings|marvosym|bbding|wasy|icon|emoji|symbola|\bfa\d/i;

function iconCodePoints(text: string): string[] {
  const bad: string[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (
      (cp >= 0xe000 && cp <= 0xf8ff) ||
      cp >= 0xf0000 ||
      (cp >= 0x2600 && cp <= 0x27bf) ||
      (cp >= 0x1f000 && cp <= 0x1faff) ||
      (cp >= 0x2b00 && cp <= 0x2bff) ||
      cp === 0xfffd
    ) {
      bad.push(`U+${cp.toString(16).toUpperCase().padStart(4, '0')}`);
    }
  }
  return bad;
}

const digits = (s: string): string => s.replace(/\D/g, '');

function check(name: string, passed: boolean, detail: string): AtsCheck {
  return { name, passed, detail: detail.slice(0, 2000) };
}

export interface AtsOptions extends ExtractOptions {
  /** Lines from the top of page 1 searched for the contact details (default 6). */
  contactLines?: number;
  /** Minimum extractable characters on page 1 (default 200). */
  minChars?: number;
  /** Text extraction (default: pdf.js in the worker thread, `pdf-host.ts`). */
  extract?: (pdf: Uint8Array, options: ExtractOptions) => Promise<PdfText>;
}

/** Runs every check on already-extracted text (exported for tests). */
export function evaluate(text: PdfText, expect: AtsExpectations, options: AtsOptions = {}): AtsReport {
  const checks: AtsCheck[] = [];
  const pages = text.pages;
  const visual = pages.flatMap((p) => p.visualLines);
  const stream = pages.flatMap((p) => p.streamLines);
  const fullText = normalizeText(visual.map((l) => l.text).join(' '));

  checks.push(check('single_page', text.pageCount === 1, `${text.pageCount} page(s)`));

  const chars = fullText.replace(/\s/g, '').length;
  const minChars = options.minChars ?? 200;
  checks.push(check('text_extractable', chars >= minChars, `${chars} characters of text (minimum ${minChars})`));

  const images = pages.reduce((n, p) => n + p.imageCount, 0);
  checks.push(check('no_images', images === 0, images === 0 ? 'no images' : `${images} image(s); text inside images is invisible to an ATS`));

  // Contact line.
  const top = normalizeText(
    (pages[0]?.visualLines ?? [])
      .slice(0, options.contactLines ?? 6)
      .map((l) => l.text)
      .join(' \n '),
  );
  const missing: string[] = [];
  const email = EMAIL.exec(top)?.[0];
  if (!email) missing.push('email');
  else if (expect.contact.email && email.toLowerCase() !== expect.contact.email.toLowerCase()) missing.push(`email (found ${email})`);
  const phone = PHONE.exec(top)?.[0];
  if (!phone) missing.push('phone');
  else if (expect.contact.phone && digits(phone) !== digits(expect.contact.phone).slice(-digits(phone).length)) missing.push('phone (different number)');
  if (expect.contact.location) {
    if (!top.includes(normalizeText(expect.contact.location))) missing.push('city');
  } else if (!CITY.test(top)) {
    missing.push('city');
  }
  if (expect.contact.name && !top.includes(normalizeText(expect.contact.name))) missing.push('name');
  checks.push(check('contact_line', missing.length === 0, missing.length === 0 ? 'name, email, phone and city found at the top' : `missing or unreadable: ${missing.join(', ')}`));

  // Headings in order.
  const lineTexts = visual.map((l) => normalizeText(l.text).toUpperCase());
  let from = 0;
  const notFound: string[] = [];
  for (const h of expect.headings) {
    const want = normalizeText(h).toUpperCase();
    const at = lineTexts.findIndex((t, i) => i >= from && t === want);
    if (at < 0) notFound.push(h);
    else from = at + 1;
  }
  checks.push(
    check(
      'headings_in_order',
      notFound.length === 0,
      notFound.length === 0 ? `${expect.headings.length} heading(s) in order` : `not found in order: ${notFound.join(', ')}`,
    ),
  );

  // Icon glyphs.
  const badPoints = [...new Set(iconCodePoints(visual.map((l) => l.text).join('')))];
  const badFonts = [...new Set(pages.flatMap((p) => p.fonts).filter((f) => ICON_FONT.test(f.replace(/^[A-Z]{6}\+/, ''))))];
  checks.push(
    check(
      'no_icon_glyphs',
      badPoints.length === 0 && badFonts.length === 0,
      badPoints.length === 0 && badFonts.length === 0
        ? 'no icon or private-use glyphs'
        : [badPoints.length ? `symbols ${badPoints.slice(0, 10).join(' ')}` : '', badFonts.length ? `icon fonts ${badFonts.join(', ')}` : '']
            .filter(Boolean)
            .join('; '),
    ),
  );

  // Hyphen-split words at line ends.
  const splits: string[] = [];
  for (let i = 0; i + 1 < visual.length; i++) {
    const a = visual[i]!.text;
    const b = visual[i + 1]!.text;
    const m = /([A-Za-z]+)[-­‐]$/.exec(a);
    const n = /^([a-z]+)/.exec(b);
    if (m && n) splits.push(`${m[1]}-/${n[1]}`);
  }
  checks.push(check('no_split_words', splits.length === 0, splits.length === 0 ? 'no words split across lines' : `split: ${splits.slice(0, 10).join(', ')}`));

  // Skills verbatim.
  const absent = expect.skills.filter((s) => !fullText.includes(normalizeText(s)));
  checks.push(
    check(
      'skills_verbatim',
      absent.length === 0,
      absent.length === 0 ? `${expect.skills.length} skill(s) found verbatim` : `not found verbatim: ${absent.slice(0, 20).join(', ')}`,
    ),
  );

  // Reading order: the content stream must run top to bottom (no jumps back up = no columns).
  const jumps: string[] = [];
  for (let i = 1; i < stream.length; i++) {
    const prev: PdfLine = stream[i - 1]!;
    const cur: PdfLine = stream[i]!;
    if (cur.page !== prev.page) continue;
    if (cur.y - prev.y > Math.max(20, 2 * prev.height)) jumps.push(`"${cur.text.slice(0, 30)}" after "${prev.text.slice(0, 30)}"`);
  }
  checks.push(check('reading_order', jumps.length === 0, jumps.length === 0 ? 'text reads top to bottom' : `text jumps back up: ${jumps.slice(0, 5).join('; ')}`));

  return { passed: checks.every((c) => c.passed), pageCount: text.pageCount, checks };
}

async function readPdf(pdf: Uint8Array, options: AtsOptions): Promise<PdfText | AtsReport> {
  try {
    // Only the extraction caps cross to the worker (structured clone).
    const caps: ExtractOptions = {};
    if (options.maxBytes !== undefined) caps.maxBytes = options.maxBytes;
    if (options.maxPages !== undefined) caps.maxPages = options.maxPages;
    return await (options.extract ?? extractPdfTextOffThread)(pdf, caps);
  } catch (err) {
    const detail = err instanceof PdfTextError ? err.message : 'the PDF could not be read';
    return { passed: false, pageCount: 0, checks: [check('pdf_readable', false, detail)] };
  }
}

/**
 * Extracts the PDF's text (in the pdf.js worker thread, B1-02) and checks it. An unreadable PDF
 * fails with a single `pdf_readable` check.
 */
export async function checkAts(pdf: Uint8Array, expect: AtsExpectations, options: AtsOptions = {}): Promise<AtsReport> {
  const text = await readPdf(pdf, options);
  return 'checks' in text ? text : evaluate(text, expect, options);
}

/** What the letter ATS check looks for: the contact header and every paragraph of the letter. */
export interface LetterExpectations {
  contact: AtsExpectations['contact'];
  /** The letter's paragraphs as plain text (salutation, body, closing, sign-off). */
  paragraphs: string[];
}

/** Letters and digits only, lower case, accents removed: what must survive extraction unchanged. */
function letterKey(s: string): string {
  return normalizeText(s)
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9]/g, '')
    .toLowerCase();
}

/**
 * B3-B04: like `letterKey`, but the symbols LaTeX can swallow after a line break (`*` = the star
 * form of `\\`, `[ ]` = its optional argument) are kept, so a lost one fails the check.
 */
function letterSymbolKey(s: string): string {
  return normalizeText(s)
    .normalize('NFKD')
    .replace(/[∗⁎]/g, '*')
    .replace(/[^A-Za-z0-9*[\]]/g, '')
    .toLowerCase();
}

/**
 * Runs the resume checks that apply to a cover letter (one page, extractable text, no images,
 * contact line, no icon glyphs, no split words, reading order) plus `letter_text`: every paragraph's
 * letters and digits appear in the extracted text, in order.
 */
export function evaluateLetter(text: PdfText, expect: LetterExpectations, options: AtsOptions = {}): AtsReport {
  const base = evaluate(text, { headings: [], skills: [], contact: expect.contact }, { minChars: 100, ...options });
  const checks = base.checks.filter((c) => c.name !== 'headings_in_order' && c.name !== 'skills_verbatim');
  const extracted = text.pages.flatMap((p) => p.visualLines).map((l) => l.text).join(' ');
  const missing: string[] = [];
  // Letters and digits in order, then the same with the swallowable symbols kept (B3-B04): the PDF
  // text must equal the approved text.
  for (const keyOf of [letterKey, letterSymbolKey]) {
    const full = keyOf(extracted);
    let from = 0;
    for (const para of expect.paragraphs) {
      const key = keyOf(para);
      if (key === '') continue;
      const at = full.indexOf(key, from);
      if (at < 0) {
        if (!missing.includes(para.slice(0, 40))) missing.push(para.slice(0, 40));
      } else from = at + key.length;
    }
  }
  checks.push(
    check(
      'letter_text',
      missing.length === 0,
      missing.length === 0 ? `${expect.paragraphs.length} paragraph(s) found in order` : `not found as written: ${missing.slice(0, 5).map((m) => `"${m}"`).join(', ')}`,
    ),
  );
  return { passed: checks.every((c) => c.passed), pageCount: text.pageCount, checks };
}

/** The cover-letter PDF check (off-thread extraction like `checkAts`). */
export async function checkLetterAts(pdf: Uint8Array, expect: LetterExpectations, options: AtsOptions = {}): Promise<AtsReport> {
  const text = await readPdf(pdf, options);
  return 'checks' in text ? text : evaluateLetter(text, expect, options);
}
