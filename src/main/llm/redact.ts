/**
 * PII redaction before any cloud call (SECURITY §4.5 "Data minimization and redaction").
 *
 * Two layers, applied to every string that leaves the machine (system, trusted, each untrusted):
 * 1. **The user's own values** from the Profile, injected by the caller:
 *    - `sensitiveValues` (address parts, work-auth, sponsorship and self-ID answers, phone, email,
 *      ...): matched after the same normalization as the input, case-insensitively, with spaces and
 *      hyphens optional between the value's parts (B1-RB2-04: `M5V 2T6` also matches `M5V2T6` and
 *      `M5V-2T6`; a value with digits may be split anywhere). **Word-like** values (only letters,
 *      marks, apostrophes, periods, spaces and hyphens: names, the work-auth phrase, a self-described
 *      gender) and every value shorter than 4 characters match only as whole words, with
 *      script-aware boundaries: no `\p{L}\p{M}\p{N}` character directly before or after (B1-RC03:
 *      `Tran` never masks *transfer*, `Mark` never *marketing*, `Chen` never *kitchen*). The glued
 *      full name (`WillTran`) still matches, because spaces between parts are optional. Other values
 *      (email, phone, postal code) match anywhere. A phone-shaped value (an extension such as
 *      `ext. 12` is ignored for this) also matches its last seven digits with up to three
 *      non-alphanumeric characters between digits (`416_555_0199`, `416 • 555 • 0199`, B1-RC04),
 *      bare digit runs included. {@link buildRedactionRules} builds these from the Profile;
 *    - **ambiguous single words** (B1-RC03 rule): a one-word value that is also an ordinary
 *      lower-case English word ({@link COMMON_WORD_NAMES}: `Will`, `Mark`, `Grace`, `King`, ...) is
 *      masked when written with any capital letter (`Will`, `WILL`, also at a sentence start), as
 *      part of the full name (`Will Tran`, `WillTran`), or in handle context (after `/ @ _ . #`, or
 *      before `@ _`: `github.com/will`, `will_t`). An all-lower-case occurrence in prose (`you will
 *      own`, `mark as done`) is left alone. This over-masks a capitalized common word (`Will you…`)
 *      rather than ever leaking a capitalized name;
 *    - `salary` (the Profile salary range): both amounts in every common spelling (`95000`, `95,000`,
 *      `95 000`, `95k`, `$95K`, `95 000,00 $`, `CA$95,000`, `95k-110k`, ...), see `findSalarySpans`.
 * 2. **Generic patterns**: emails and phone numbers (a `+`/`00` prefix or separators required).
 *    Callers may add more patterns.
 *
 * B1-RB03 design: no generic salary, address or postal-code patterns here. Resume metrics (`$2M`,
 * `120k+ users`), ranges of requests and job IDs must reach the model; the user's own salary, phone
 * and contact details are masked exactly via layer 1. (The log redactor still masks generic shapes.)
 *
 * Text is normalized first ({@link normalizeForPii}: NFKC, non-ASCII digits folded, dash variants and
 * NBSP unified, zero-width / soft-hyphen format characters removed) so other spellings cannot slip
 * past the patterns. The pattern set and normalization are shared with the log redactor.
 *
 * B1-RB2-03: while redacting, each replaced span becomes an internal placeholder made of
 * private-use characters (no letter or digit a value could match), so later rules never match inside
 * an earlier replacement; the `[REDACTED_…]` tags are written at the end. `leftovers()` likewise
 * replaces every tag by a non-alphanumeric sentinel before it looks for values, so a value such as
 * `Reda`, `Sonal` or `Act` never "leaks" from inside a tag.
 */
import { CLOUD_PII_PATTERNS, findSalarySpans, normalizeForPii, replacePattern, replaceSpans, type PiiPattern } from '../log/pii';

export type RedactionKind = 'personal' | 'email' | 'phone' | 'address' | 'postal_code' | 'salary' | 'custom';

export interface RedactionPattern {
  kind: RedactionKind;
  /** Must be global (`g`); a non-global pattern is copied with `g` added. */
  pattern: RegExp;
  /** Optional post-check on a match; false leaves it in place. */
  accept?: PiiPattern['accept'];
}

export interface RedactionRules {
  /** Exact Profile values to remove (work-auth, sponsorship, self-ID, contact details...). */
  sensitiveValues?: readonly string[];
  /** The Profile salary range (`Profile.salary`); both amounts are masked in every common spelling. */
  salary?: { min: number; max: number } | null;
  /** Extra patterns on top of the built-in ones. */
  extraPatterns?: readonly RedactionPattern[];
}

export interface RedactionResult {
  text: string;
  /** Number of spans replaced. */
  count: number;
}

export interface PiiRedactor {
  redact(text: string): RedactionResult;
  /**
   * Sensitive values (4+ chars) still present in `text`, compared case- and space-insensitively.
   * Used as a post-check: anything returned here means redaction failed and nothing may be sent.
   */
  leftovers(text: string): string[];
}

const KINDS: readonly RedactionKind[] = ['personal', 'email', 'phone', 'address', 'postal_code', 'salary', 'custom'];
const TAG = (kind: RedactionKind) => `[REDACTED_${kind.toUpperCase()}]`;

/** Private-use code points for the internal placeholders (stripped from input first). */
const PH_OPEN = '';
const PH_CLOSE = '';
const PH_BASE = 0xe010;
const PH_CHARS = /[-]/g;
const placeholder = (kind: RedactionKind) => `${PH_OPEN}${String.fromCharCode(PH_BASE + KINDS.indexOf(kind))}${PH_CLOSE}`;
const PLACEHOLDER_RE = /([-])/g;
const tagsFromPlaceholders = (s: string) => s.replace(PLACEHOLDER_RE, (_m, c: string) => TAG(KINDS[c.charCodeAt(0) - PH_BASE] ?? 'custom'));
/** Any redaction tag, as written by this module. */
const TAG_RE = /\[REDACTED_[A-Z_]{1,20}\]/g;
/** What `leftovers()` puts in place of a tag: not a letter, digit, space or hyphen. */
const TAG_SENTINEL = '￼';

/** Built-in pattern rules (email + phone, shared with the log redactor), in application order. */
export const BUILTIN_PATTERNS: readonly RedactionPattern[] = CLOUD_PII_PATTERNS;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const collapse = (s: string) => normalizeForPii(s).toLowerCase().replace(/\s+/g, ' ').trim();

/** Between two parts of a value: any spaces / hyphens, or none (B1-RB2-04). */
const FLEX_SEP = '[\\s-]*';

/** Only letters, marks, apostrophes, periods, spaces and hyphens, with at least one letter. */
const WORD_LIKE_RE = /^(?=.*\p{L})[\p{L}\p{M}'’. -]+$/u;
/** Script-aware word boundaries (B1-RC03). */
const NOT_AFTER_WORD = '(?<![\\p{L}\\p{M}\\p{N}])';
const NOT_BEFORE_WORD = '(?![\\p{L}\\p{M}\\p{N}])';

/**
 * Names that are also ordinary lower-case English words. For these one-word values an all-lower-case
 * occurrence in prose is not masked (file header, "ambiguous single words").
 */
// prettier-ignore
export const COMMON_WORD_NAMES: ReadonlySet<string> = new Set([
  'will', 'mark', 'grace', 'hope', 'faith', 'joy', 'rose', 'may', 'june', 'april', 'august', 'summer',
  'autumn', 'dawn', 'eve', 'ivy', 'iris', 'lily', 'daisy', 'ruby', 'amber', 'pearl', 'crystal', 'honor',
  'honey', 'sky', 'river', 'rain', 'storm', 'star', 'bill', 'bob', 'rob', 'pat', 'sue', 'art', 'ray',
  'guy', 'frank', 'gene', 'miles', 'chase', 'chance', 'chip', 'chuck', 'drew', 'grant', 'hunter', 'jack',
  'jay', 'lance', 'max', 'mason', 'nick', 'penny', 'pierce', 'reed', 'rich', 'sandy', 'sterling', 'wade',
  'wren', 'young', 'king', 'hall', 'ward', 'park', 'long', 'white', 'black', 'brown', 'green', 'gray',
  'grey', 'wood', 'woods', 'stone', 'hill', 'field', 'lane', 'cook', 'baker', 'page', 'price', 'rice',
  'bell', 'bush', 'best', 'little', 'small', 'short', 'strong', 'sharp', 'swift', 'fox', 'wolf', 'bird',
  'crane', 'hawk', 'lamb', 'marsh', 'moss', 'ash', 'oak', 'banks', 'booth', 'bond', 'brook', 'cash',
  'case', 'clay', 'cross', 'day', 'dean', 'fair', 'golden', 'good', 'hale', 'hart', 'holly', 'house',
  'keen', 'law', 'love', 'march', 'mercy', 'noble', 'parks', 'pike', 'pope', 'power', 'rush', 'sage',
  'sweet', 'temple', 'vale', 'wise', 'worth', 'an', 'do', 'sun', 'moon', 'hero', 'major', 'baron',
]);

/** Handle / URL context around a match: `github.com/will`, `@will`, `will_t`. */
function handleContext(text: string | undefined, offset: number | undefined, length: number): boolean {
  if (text === undefined || offset === undefined) return true;
  return /[/@_.#]/.test(text[offset - 1] ?? '') || /[@_]/.test(text[offset + length] ?? '');
}

type Accept = NonNullable<RedactionPattern['accept']>;

/** Post-check for a one-word {@link COMMON_WORD_NAMES} value: skip an all-lower-case prose occurrence. */
const commonWordAccept: Accept = (m, text, offset) => m !== m.toLowerCase() || handleContext(text, offset, m.length);

/**
 * A value's pattern: its parts (split at spaces and hyphens) joined by {@link FLEX_SEP}. A value with
 * a digit (postal code, phone, unit number) may also be split anywhere in the text, so `M5V2T6`
 * stored matches `M5V 2T6` and `M5V-2T6` and vice versa. Word-like and short values get
 * script-aware word boundaries (B1-RC03).
 */
function valuePattern(value: string): RegExp {
  const v = value.trim();
  const parts = /\d/.test(v) ? [...v.replace(/[\s-]+/g, '')] : v.split(/[\s-]+/).filter(Boolean);
  const body = parts.map(escapeRegExp).join(FLEX_SEP);
  if (v.length >= 4 && !WORD_LIKE_RE.test(v)) return new RegExp(body, 'giu');
  return new RegExp(`${NOT_AFTER_WORD}${body}${NOT_BEFORE_WORD}`, 'giu');
}

/** The value's rule: its pattern, plus the lower-case-prose exception for an ambiguous word. */
function valueRule(value: string): RedactionPattern {
  const v = value.trim();
  const ambiguous = !/[\s-]/.test(v) && COMMON_WORD_NAMES.has(v.toLowerCase());
  return ambiguous ? { kind: 'personal', pattern: valuePattern(v), accept: commonWordAccept } : { kind: 'personal', pattern: valuePattern(v) };
}

/** True if `rule` has an accepted match in `text`. */
function hasMatch(rule: RedactionPattern, text: string): boolean {
  const re = rule.pattern;
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (!rule.accept || rule.accept(m[0], text, m.index)) return true;
    if (m[0].length === 0) re.lastIndex += 1;
  }
  return false;
}

/** A trailing phone extension ("ext. 12", "x12", "extension 12"). */
const PHONE_EXT_RE = /\s*(?:,|;)?\s*(?:ext(?:ension)?\.?|x|#)\s*\d{1,6}\s*$/i;

/**
 * A phone-shaped Profile value (only digits and separators, 7+ digits) also matches its last seven
 * digits with any separators, plus up to eight digits in front (country code, trunk 0, area code), so
 * "+92 300 1234567" stored covers "0300 1234567", "923001234567" and "300/123/4567" in the resume.
 */
function phoneDigitsPattern(raw: string): RegExp | null {
  // B1-RB2-04: "416-555-0199 ext. 12" is still phone-shaped; the extension is not part of the digits.
  const value = raw.replace(PHONE_EXT_RE, '');
  if (!/^[\d\s+()./·-]+$/.test(value)) return null;
  const digits = value.replace(/\D/g, '');
  if (digits.length < 7) return null;
  // B1-RC04: up to three of any non-alphanumeric characters (`_ • | ~ *` too), never a placeholder.
  const sep = '[^\\p{L}\\p{N}\\p{Co}]{0,3}';
  const tail = digits.slice(-7).split('').join(sep);
  return new RegExp(`(?<![\\d+])\\+?(?:\\d${sep}){0,8}${tail}(?!\\d)`, 'gu');
}

function ensureGlobal(re: RegExp): RegExp {
  return re.global ? re : new RegExp(re.source, `${re.flags}g`);
}

export function createPiiRedactor(rules: RedactionRules = {}): PiiRedactor {
  const values = [...new Set((rules.sensitiveValues ?? []).map((v) => normalizeForPii(v).replace(PH_CHARS, '').trim()))]
    .filter((v) => v.length >= 2)
    .sort((a, b) => b.length - a.length);
  const valueRules: RedactionPattern[] = values.map(valueRule);
  /** The value rules `leftovers()` checks (same post-checks as `redact`), with the collapsed value each one reports. */
  const checks = values.map((v) => ({ value: collapse(v), rule: valueRule(v) }));
  for (const v of values) {
    const digits = phoneDigitsPattern(v);
    if (digits) valueRules.push({ kind: 'personal', pattern: digits });
  }
  const patterns: RedactionPattern[] = [
    ...valueRules,
    ...BUILTIN_PATTERNS,
    ...(rules.extraPatterns ?? []).map((p) => ({ kind: p.kind, pattern: ensureGlobal(p.pattern) })),
  ];
  const amounts = rules.salary ? [rules.salary.min, rules.salary.max].filter((a) => Number.isFinite(a) && a > 0) : [];

  return {
    redact(text) {
      let out = normalizeForPii(text).replace(PH_CHARS, '�');
      let count = 0;
      for (const p of patterns) {
        out = replacePattern(out, p, () => {
          count += 1;
          return placeholder(p.kind);
        });
      }
      if (amounts.length > 0) {
        out = replaceSpans(out, findSalarySpans(out, amounts), () => {
          count += 1;
          return placeholder('salary');
        });
      }
      return { text: tagsFromPlaceholders(out), count };
    },
    leftovers(text) {
      // Text inside redaction tags is never a leftover (B1-RB2-03).
      const hay = normalizeForPii(text).replace(TAG_RE, TAG_SENTINEL);
      const left: string[] = [];
      for (const { value, rule } of checks) {
        if (hasMatch(rule, hay)) left.push(value);
      }
      if (amounts.length > 0 && findSalarySpans(hay, amounts).length > 0) left.push('[profile salary]');
      return left;
    },
  };
}
