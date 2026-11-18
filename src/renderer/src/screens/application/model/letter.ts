/**
 * Cover-letter model (M3-2, NOTES-tailoring rounds 4–6). The stored letter is plain text:
 *
 *   salutation ¶ opening (+ relocation line) ¶ body paragraphs… ¶ [motivation] ¶ closing ¶ "Sincerely,\n<name>"
 *
 * Code writes the salutation, opening, relocation line, closing and sign-off (read-only here); the
 * motivation paragraph is the user's own Profile text; only the body is AI-written (cited sentences,
 * each checked against its cited source in main). The review edits the body only and re-assembles the
 * letter around it. A letter that does not have this shape (e.g. edited outside the body before) is
 * shown and edited as a whole.
 *
 * Citations come from `PreparedApplication.letterSentences` (M3-0c): a body sentence found there shows
 * the entry main verified it against; one not found there was written or changed by the user. The list
 * is empty after the user edited the letter and for drafts stored before M3-0c: then each sentence gets
 * the closest entry of the user's content by shared words, labelled as a hint, not a citation.
 */
import type { ContentItem } from '../../../../../shared/contracts';
import type { CitedSentence } from './m3-0c';
import { headingOf } from './resume-diff';
import { contentWords, norm, plain, splitParagraphs, splitSentences } from './text';

const OPENINGS = ['I am writing to apply for ', 'I am excited to apply for ', 'Please accept my application for '];
const CLOSING = /^Thank you for (considering my application|your time and consideration|reviewing my application)\./;
const SALUTATION = /^Dear [^\n]{1,200},$/;
const SIGN_OFF = /^Sincerely,(\n[^\n]*)?$/;

export interface ClosestSource {
  itemId: string;
  /** "Software Developer, Acme" (the entry) or the entry label for a bullet. */
  label: string;
  /** The bullet or entry text. */
  text: string;
  /** Shared content words / content words of the sentence. */
  overlap: number;
}

export interface LetterSentence {
  text: string;
  /**
   * - `cited`: an AI sentence with the entry main verified it against (M3-0c `letterSentences`);
   * - `yours`: not an AI sentence main kept (the user wrote or changed it): never re-checked;
   * - `unknown`: no citations stored (letter edited, or prepared before M3-0c): `closest` is a hint.
   */
  origin: 'cited' | 'yours' | 'unknown';
  cite: { itemId: string; label: string } | null;
  closest: ClosestSource | null;
}

export interface LetterModel {
  /** True when the framing was recognised: only the body is editable. */
  structured: boolean;
  empty: boolean;
  salutation: string | null;
  /** Opening line, with the relocation line when present (code-written). */
  opening: string | null;
  /** The user's Profile motivation paragraph (never AI-written). */
  motivation: string | null;
  closing: string | null;
  signOff: string | null;
  /** AI body paragraphs (or the whole letter when not structured). */
  body: LetterSentence[][];
  /** The editable text: body paragraphs separated by a blank line (whole letter when not structured). */
  editable: string;
}

/** Same cleanup main applies to `Profile.letterMotivation` (whitespace only matters for matching). */
function motivationKey(text: string | null | undefined): string {
  if (!text) return '';
  return norm(text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' '));
}

interface Match {
  item: ContentItem;
  top: ContentItem | undefined;
  overlap: number;
}

/** Closest pool entry or bullet for a sentence, by shared content words (≥ 2 shared, ≥ 30 %). */
export function closestSource(sentence: string, pool: readonly ContentItem[]): ClosestSource | null {
  const words = new Set(contentWords(sentence));
  if (words.size === 0) return null;
  const byId = new Map(pool.map((i) => [i.id, i]));
  let best: Match | null = null;
  let bestShared = 0;
  for (const item of pool) {
    if (item.section === 'contact' || item.text.trim() === '') continue;
    const top = item.parentId ? byId.get(item.parentId) : item;
    const ctx = new Set(contentWords([item.text, top?.fields.title, top?.fields.org].filter(Boolean).join(' ')));
    let shared = 0;
    for (const w of words) if (ctx.has(w)) shared++;
    const overlap = shared / words.size;
    if (shared > bestShared || (shared === bestShared && best && overlap > best.overlap)) {
      best = { item, top, overlap };
      bestShared = shared;
    }
  }
  if (!best || bestShared < 2 || best.overlap < 0.3) return null;
  const label = headingOf(best.top, best.item.id).label;
  return { itemId: best.item.id, label, text: plain(best.item.text), overlap: Math.round(best.overlap * 100) / 100 };
}

function sentencesOf(paragraphs: readonly string[], pool: readonly ContentItem[], citations: readonly CitedSentence[] | undefined): LetterSentence[][] {
  const byText = new Map<string, CitedSentence>();
  for (const c of citations ?? []) byText.set(norm(c.text), c);
  return paragraphs.map((p) =>
    splitSentences(p).map((text): LetterSentence => {
      if (!citations || citations.length === 0) return { text, origin: 'unknown', cite: null, closest: closestSource(text, pool) };
      const c = byText.get(norm(text));
      if (c) return { text, origin: 'cited', cite: { itemId: c.cites, label: c.citeLabel || c.cites }, closest: null };
      return { text, origin: 'yours', cite: null, closest: null };
    }),
  );
}

export interface ParseLetterOptions {
  pool?: readonly ContentItem[];
  motivation?: string | null;
  /** `letterSentences`; empty = no citations stored (closest-match hints instead). */
  citations?: readonly CitedSentence[] | undefined;
}

export function parseLetter(text: string, opts: ParseLetterOptions = {}): LetterModel {
  const pool = opts.pool ?? [];
  const citations = opts.citations;
  const paras = splitParagraphs(text);
  const blank: LetterModel = {
    structured: false,
    empty: true,
    salutation: null,
    opening: null,
    motivation: null,
    closing: null,
    signOff: null,
    body: [],
    editable: '',
  };
  if (paras.length === 0) return blank;
  const [salutation, opening] = paras;
  const signOff = paras.at(-1)!;
  const closing = paras.at(-2) ?? '';
  const framed =
    paras.length >= 5 &&
    SALUTATION.test(salutation!) &&
    OPENINGS.some((o) => opening!.startsWith(o)) &&
    CLOSING.test(closing) &&
    SIGN_OFF.test(signOff);
  if (!framed) {
    return { ...blank, empty: false, body: sentencesOf(paras, pool, citations), editable: paras.join('\n\n') };
  }
  let body = paras.slice(2, -2);
  let motivation: string | null = null;
  const mKey = motivationKey(opts.motivation);
  const last = body.at(-1);
  // Main trims the Profile text at a sentence boundary, so the paragraph is a prefix of it.
  if (last !== undefined && mKey !== '' && body.length > 1 && mKey.startsWith(norm(last))) {
    motivation = last;
    body = body.slice(0, -1);
  }
  return {
    structured: true,
    empty: false,
    salutation: salutation!,
    opening: opening!,
    motivation,
    closing,
    signOff,
    body: sentencesOf(body, pool, citations),
    editable: body.join('\n\n'),
  };
}

/**
 * The full letter after the user edited the body. For a structured letter the framing and motivation are
 * put back unchanged around the edited body; an empty body gives `''` (no letter, like main: a letter is
 * never framing alone).
 */
export function assembleLetterText(model: LetterModel, editedBody: string): string {
  const body = splitParagraphs(editedBody);
  if (!model.structured) return body.join('\n\n');
  if (body.length === 0) return '';
  return [model.salutation!, model.opening!, ...body, ...(model.motivation ? [model.motivation] : []), model.closing!, model.signOff!].join('\n\n');
}

/** True when the edited body differs from the stored one (whitespace-insensitive per paragraph). */
export function letterChanged(model: LetterModel, editedBody: string): boolean {
  const a = splitParagraphs(model.editable).map(norm);
  const b = splitParagraphs(editedBody).map(norm);
  return a.length !== b.length || a.some((p, i) => p !== b[i]);
}
