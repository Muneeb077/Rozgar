/**
 * Shared normalisation for captured screening questions (M3-0a, B2-11). Every ATS parser yields
 * `RawQuestion`s; `normalizeQuestions` turns them into contract `ScreeningQuestion`s:
 *
 * - labels: entities already decoded by the parser; NFKC, control/format characters removed,
 *   whitespace collapsed, a trailing required marker (`*`, `✱`) dropped, length-capped;
 * - standard identity fields the filler already handles are dropped: name, email, phone, resume/CV,
 *   cover letter and profile links (by the ATS field key, or by a short label of exactly that shape);
 * - duplicates (same folded label) are merged: first occurrence wins, `required` if any copy is;
 * - options: cleaned, de-duplicated, only for `select` / `multiselect`;
 * - at most `MAX_QUESTIONS`.
 *
 * Posting data is untrusted: nothing here is executed or rendered as HTML.
 */
import type { ScreeningQuestion, ScreeningQuestionKind } from '../../../shared/contracts';
import { foldWords } from '../../pipeline/text';

export const MAX_QUESTIONS = 200;
const MAX_LABEL = 2000;
const MAX_OPTION = 500;
const MAX_OPTIONS = 200;

export interface RawQuestion {
  label: string;
  kind: ScreeningQuestionKind;
  required: boolean;
  options?: readonly string[];
  /** The ATS's own field key (`first_name`, `_systemfield_email`, `cards[…]`), when it has one. */
  key?: string;
}

/** ATS field keys of the standard identity fields (Greenhouse names, Ashby system paths). */
const IDENTITY_KEYS = new Set([
  'first_name', 'last_name', 'preferred_name', 'name', 'email', 'phone', 'resume', 'resume_text', 'cover_letter',
  'cover_letter_text', '_systemfield_name', '_systemfield_email', '_systemfield_phone', '_systemfield_resume',
  '_systemfield_cover_letter', '_systemfield_linkedin', '_systemfield_github', '_systemfield_website',
]);

/** A short label that is only a standard identity field ("LinkedIn Profile", "Phone Number", "Resume/CV"). */
const IDENTITY_LABEL =
  /^(?:(?:legal|full|first|given|last|family|preferred|middle|your)\s+)*(?:name|first name|last name|surname|family name)$|^(?:your\s+)?e ?mail(?: address)?$|^(?:your\s+)?(?:phone|mobile|cell|telephone)(?: number)?$|^(?:resume|cv|resume cv|cv resume|cover letter|resume and cover letter)$|^(?:your\s+)?(?:linked ?in|git ?hub|portfolio|personal website|website|other website|twitter|x|blog|personal site)(?:\s+(?:profile|url|link|page|account|handle))*(?: url)?$/;

/** Control characters and line/paragraph separators: a word break, so they become a space. */
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
/**
 * Format and default-ignorable characters (soft hyphen, zero-width space / joiner / non-joiner, word
 * joiner, BOM, bidi controls, variation selectors, Hangul fillers, tags). Invisible, so they are
 * **removed**, never turned into a space (B3-B01): `gen&shy;der` must read `gender` for the
 * sensitive-question rules, exactly as the raw label does.
 */
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

/** Cleans a label or option text: NFKC, invisible characters removed, control characters → space, whitespace collapsed. */
export function cleanText(s: string, max: number): string {
  return s.normalize('NFKC').replace(INVISIBLE, '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();
}

function cleanLabel(s: string): string {
  return cleanText(s, MAX_LABEL + 10)
    .replace(/\s*[*✱]+\s*$/u, '')
    .replace(/\s*\(\s*required\s*\)\s*$/i, '')
    .trim()
    .slice(0, MAX_LABEL)
    .trim();
}

/** True for a standard identity field that the filler fills from the Profile and the generated files. */
export function isIdentityField(label: string, key?: string): boolean {
  if (key !== undefined && IDENTITY_KEYS.has(key.toLowerCase())) return true;
  return IDENTITY_LABEL.test(foldWords(label));
}

export function normalizeQuestions(raw: readonly RawQuestion[]): ScreeningQuestion[] {
  const out: ScreeningQuestion[] = [];
  const byLabel = new Map<string, ScreeningQuestion>();
  for (const r of raw) {
    if (out.length >= MAX_QUESTIONS) break;
    if (typeof r.label !== 'string') continue;
    const label = cleanLabel(r.label);
    if (label === '' || isIdentityField(label, r.key)) continue;
    const folded = foldWords(label);
    if (folded === '') continue;
    const seen = byLabel.get(folded);
    if (seen) {
      if (r.required) seen.required = true;
      continue;
    }
    const q: ScreeningQuestion = { label, kind: r.kind, required: r.required === true };
    if (r.kind === 'select' || r.kind === 'multiselect') {
      const opts: string[] = [];
      const keys = new Set<string>();
      for (const o of r.options ?? []) {
        if (typeof o !== 'string') continue;
        const t = cleanText(o, MAX_OPTION);
        const k = foldWords(t);
        if (t === '' || keys.has(k)) continue;
        keys.add(k);
        opts.push(t);
        if (opts.length >= MAX_OPTIONS) break;
      }
      if (opts.length > 0) q.options = opts;
    }
    byLabel.set(folded, q);
    out.push(q);
  }
  return out;
}
