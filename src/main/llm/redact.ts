/**
 * PII redaction before any cloud call (SECURITY §4.5 "Data minimization and redaction").
 *
 * Two layers, applied to every string that leaves the machine (system, trusted, each untrusted):
 * 1. **The user's own values** from the Profile, injected by the caller:
 *    - `sensitiveValues` (address parts, work-auth, sponsorship and self-ID answers, phone, email,
 *      ...): matched after the same normalization as the input, case-insensitively, with spaces and
 *      hyphens optional between the value's parts (B1-RB2-04: `M5V 2T6` also matches `M5V2T6` and
 *      `M5V-2T6`; a value with digits may be split anywhere); values of 4+ characters match anywhere
 *      (also inside words), shorter ones only as whole words. A phone-shaped value (an extension such
 *      as `ext. 12` is ignored for this) also matches its last seven digits in any spelling, bare
 *      digit runs included. {@link buildRedactionRules} builds these from the Profile;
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

/**
 * A value's pattern: its parts (split at spaces and hyphens) joined by {@link FLEX_SEP}. A value with
 * a digit (postal code, phone, unit number) may also be split anywhere in the text, so `M5V2T6`
 * stored matches `M5V 2T6` and `M5V-2T6` and vice versa.
 */
function valuePattern(value: string): RegExp {
  const v = value.trim();
  const parts = /\d/.test(v) ? [...v.replace(/[\s-]+/g, '')] : v.split(/[\s-]+/).filter(Boolean);
  const body = parts.map(escapeRegExp).join(FLEX_SEP);
  if (v.length >= 4) return new RegExp(body, 'giu');
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, 'giu');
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
  const sep = '[\\s./·()-]{0,3}';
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
  const valueRules: RedactionPattern[] = values.map((v) => ({ kind: 'personal', pattern: valuePattern(v) }));
  /** The value patterns `leftovers()` checks, with the collapsed value each one reports. */
  const checks = values.map((v) => ({ value: collapse(v), pattern: valuePattern(v) }));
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
      for (const { value, pattern } of checks) {
        pattern.lastIndex = 0;
        if (pattern.test(hay)) left.push(value);
      }
      if (amounts.length > 0 && findSalarySpans(hay, amounts).length > 0) left.push('[profile salary]');
      return left;
    },
  };
}
