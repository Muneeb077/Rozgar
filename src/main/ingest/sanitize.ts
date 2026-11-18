/**
 * Untrusted-text hygiene for ingested content (READMEs, portfolio pages, text files). Everything that
 * leaves this module is plain data: control and invisible formatting characters removed, whitespace
 * normalized, length capped. Nothing here interprets the text.
 */
import { ContentItemIdSchema, type ContentItem } from '../../shared/contracts/content';
import { normalizeWhitespace } from '../pipeline/html';

/** `ContentItem.text` contract cap. */
export const MAX_ITEM_TEXT = 5000;
/** `ContentFields.*` contract cap (title/org/location). */
export const MAX_FIELD_TEXT = 300;
/** `ContentFields.url` / `SourceRef.ref` contract caps. */
export const MAX_URL = 2048;
export const MAX_REF = 1000;
/** `ImportResult.warnings` contract caps. */
export const MAX_WARNING = 1000;
export const MAX_WARNINGS = 200;

/**
 * C0/C1 controls (except tab/newline), every format character (`\p{Cf}`: bidi overrides and isolates,
 * zero-width characters, the BOM, soft hyphen, and the U+E0000–E007F tag characters used for invisible
 * "ASCII smuggling" of prompt-injection text), variation selectors, private-use code points (icon-font
 * glyphs; they fail the ATS icon check) and non-characters (B1-A07), plus every
 * `\p{Default_Ignorable_Code_Point}` (combining grapheme joiner, Hangul fillers, Mongolian free
 * variation selectors, Khmer inherent vowels, reserved plane-14 code points, ...) and unassigned code
 * points (`\p{Cn}`): they render as nothing but tokenizers still read them (B1-RA04).
 */
// Variation selectors are listed on purpose (stripped one by one), hence no-misleading-character-class.
// eslint-disable-next-line no-control-regex, no-misleading-character-class
const INVISIBLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Cf}\p{Co}\u180e\u2060-\u206f\ufe00-\ufe0f\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}\ufdd0-\ufdef\ufffe\uffff\p{Default_Ignorable_Code_Point}\p{Cn}]/gu;

/**
 * Scripts whose spelling needs ZWNJ / ZWJ (Persian and Urdu in Arabic script, the Indic scripts,
 * Sinhala, ...). In Latin, Cyrillic, Greek or CJK text a joiner only hints at ligatures, so there it
 * stays stripped: English resume text is where an invisible bit stream would hide.
 */
const JOINING_SCRIPTS = [
  'Arabic',
  'Syriac',
  'Nko',
  'Mongolian',
  'Devanagari',
  'Bengali',
  'Gurmukhi',
  'Gujarati',
  'Oriya',
  'Tamil',
  'Telugu',
  'Kannada',
  'Malayalam',
  'Sinhala',
  'Tibetan',
  'Myanmar',
  'Khmer',
].map((s) => new RegExp(`^(?=[\\p{L}\\p{M}])\\p{Script_Extensions=${s}}$`, 'u'));
/** Indic viramas (and Sinhala al-lakuna): a ZWJ after one forms a half form / chillu, also at a word end. */
const VIRAMA = /^[\u094d\u09cd\u0a4d\u0acd\u0b4d\u0bcd\u0c4d\u0ccd\u0d4d\u0dca\u1039\u17d2]$/u;
const PICTOGRAPHIC = /^\p{Extended_Pictographic}$/u;
/** Emoji modifiers (skin tones) and VS16, which may sit between a pictograph and a ZWJ. */
const EMOJI_TAIL = /^(?:[\u{1f3fb}-\u{1f3ff}]|\ufe0f)$/u;

function charBefore(s: string, i: number): string {
  if (i <= 0) return '';
  const lo = s.charCodeAt(i - 1);
  return lo >= 0xdc00 && lo <= 0xdfff && i >= 2 ? s.slice(i - 2, i) : s.slice(i - 1, i);
}

function charAt(s: string, i: number): string {
  const cp = s.codePointAt(i);
  return cp === undefined ? '' : String.fromCodePoint(cp);
}

/**
 * B1-RA2-07: a single ZWNJ / ZWJ is kept between two letters / marks of one joining script, a ZWJ
 * also after an Indic virama and inside an emoji ZWJ sequence. Anything else (runs, ends, other
 * scripts, digits, spaces) is stripped like every other invisible character.
 */
function keepJoiner(s: string, i: number, joiner: string): boolean {
  const left = charBefore(s, i);
  const right = charAt(s, i + 1);
  if (left === '' || left === '\u200c' || left === '\u200d' || right === '\u200c' || right === '\u200d') return false;
  if (joiner === '\u200d') {
    if (VIRAMA.test(left)) return true;
    let j = i;
    let l = left;
    while (EMOJI_TAIL.test(l)) {
      j -= l.length;
      l = charBefore(s, j);
    }
    if (PICTOGRAPHIC.test(l) && PICTOGRAPHIC.test(right)) return true;
  }
  return JOINING_SCRIPTS.some((re) => re.test(left) && re.test(right));
}

function stripInvisible(m: string, offset: number, str: string): string {
  return (m === '\u200c' || m === '\u200d') && keepJoiner(str, offset, m) ? m : '';
}

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** Cuts at `max` characters without splitting a surrogate pair; adds an ellipsis when cut. */
export function capLength(s: string, max: number): string {
  if (s.length <= max) return s;
  let cut = s.slice(0, Math.max(0, max - 1));
  if (/[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}\u2026`;
}

/** Multi-line plain text: invisible characters removed, whitespace normalized, capped. */
export function cleanText(input: unknown, max = MAX_ITEM_TEXT): string {
  if (typeof input !== 'string' || input === '') return '';
  // Bound the work before any regex runs over hostile input.
  const bounded = input.length > max * 4 + 1000 ? input.slice(0, max * 4 + 1000) : input;
  const s = normalizeWhitespace(
    bounded.normalize('NFC').replace(LONE_SURROGATE, '').replace(/\r\n?/g, '\n').replace(INVISIBLE, stripInvisible),
  );
  return capLength(s, max);
}

/** One-line plain text (titles, names, warnings). */
export function cleanLine(input: unknown, max = MAX_FIELD_TEXT): string {
  return capLength(cleanText(input, max * 2).replace(/\s+/g, ' ').trim(), max);
}

/**
 * A web link safe to store in `fields.url`: absolute `https:`, no credentials, capped. Returns null for
 * anything else (`javascript:`, `data:`, `http:`, relative junk).
 */
export function safeHttpsUrl(input: unknown): string | null {
  if (typeof input !== 'string' || input.length === 0 || input.length > MAX_URL) return null;
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username !== '' || u.password !== '' || u.hostname === '') return null;
  const out = u.toString();
  return out.length <= MAX_URL ? out : null;
}

/** Lower-case ASCII slug for content item ids (`[a-z0-9-]`). */
export function slug(text: string, max = 40): string {
  const s = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (s.length <= max) return s;
  return s.slice(0, max).replace(/-+$/, '');
}

/** Collects warnings within the contract caps (deduplicated, each capped). */
export class Warnings {
  readonly #list: string[] = [];
  #dropped = 0;

  add(message: string): void {
    const m = cleanLine(message, MAX_WARNING);
    if (m === '' || this.#list.includes(m)) return;
    if (this.#list.length >= MAX_WARNINGS - 1) {
      this.#dropped += 1;
      return;
    }
    this.#list.push(m);
  }

  addAll(messages: Iterable<string>): void {
    for (const m of messages) this.add(m);
  }

  list(): string[] {
    return this.#dropped > 0 ? [...this.#list, `${this.#dropped} more warning(s) not shown`] : [...this.#list];
  }
}

/** Length cap of the summary bullet an ingestor emits for a supplementary project. */
export const MAX_SUMMARY_BULLET = 300;

/**
 * The child bullet `<parent id>.b1` that carries a supplementary project's description/summary
 * (B1-A05): resume layouts render a project as its heading plus child bullets, so a project whose
 * text only lives in `parent.text` would render as an empty entry. The full text (README excerpt,
 * page section) stays in `parent.text` as source material for tailoring. Returns null when there
 * is no summary text.
 */
export function summaryBullet(parent: ContentItem, summary: string): ContentItem | null {
  const text = cleanLine(summary, MAX_SUMMARY_BULLET);
  const id = `${parent.id}.b1`;
  if (text === '' || !ContentItemIdSchema.safeParse(id).success) return null;
  return {
    id,
    parentId: parent.id,
    section: parent.section,
    text,
    fields: {},
    source: { ...parent.source },
    locked: false,
    pinned: false,
    order: 0,
  };
}

/**
 * The first paragraph (blank-line separated) with at least `minChars` characters, so a title-only
 * first line (a README's `# name`) is passed over; else the first non-empty paragraph.
 */
export function firstParagraph(text: string, minChars = 40): string {
  const paragraphs = text
    .slice(0, MAX_ITEM_TEXT * 2)
    .split(/\n[ \t]*\n/)
    .map((p) => p.trim())
    .filter((p) => p !== '');
  return paragraphs.find((p) => p.length >= minChars) ?? paragraphs[0] ?? '';
}
