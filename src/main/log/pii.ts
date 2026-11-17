/**
 * Shared PII normalization, patterns and number scanner (SECURITY §4.5 cloud redaction, §4.11 log
 * redaction).
 *
 * Both the LLM gateway's cloud redactor (`src/main/llm/redact.ts`) and the log redactor
 * (`./redact.ts`) run text through {@link normalizeForPii} first. What each one then masks differs
 * (B1-RB03 design decision):
 * - **Cloud** ({@link CLOUD_PII_PATTERNS}): generic **email** and **phone** patterns only, plus the
 *   user's own Profile values (exact strings, phone digits and the Profile salary in every common
 *   spelling via {@link findSalarySpans} with `amounts`). Generic salary/address patterns are *not*
 *   applied, so resume metrics (`$2M`, `120k+ users`), request ranges and job IDs reach the model.
 * - **Logs** ({@link LOG_PII_PATTERNS} + generic salary spans): everything the cloud masks plus
 *   addresses, postal codes, bare digit-run phones and generic salary shapes. Over-masking a log is
 *   harmless.
 *
 * Generic phone patterns need a `+` / `00` prefix or separators; a bare digit run is masked in the
 * cloud only when it matches the Profile phone (logs mask bare runs too).
 *
 * Normalization (before any matching):
 * - NFKC (full-width digits, ligatures, compatibility forms);
 * - every decimal digit (`\p{Nd}`: Arabic-Indic, Devanagari, ...) folded to ASCII `0-9`;
 * - every dash-like character (`\p{Pd}`, U+2010–U+2015, U+2212 minus) mapped to `-`;
 * - every space separator (`\p{Zs}`: NBSP, narrow NBSP, thin space, ...) mapped to a plain space;
 * - every format character (`\p{Cf}`: soft hyphen, zero-width space/joiners, BOM, bidi controls,
 *   Unicode tag characters) removed.
 *
 * Linear time (B1-RB01): every regex has bounded repetition from an anchored start, and amounts are
 * found by {@link scanNumbers}, a single left-to-right pass over digit groups followed by a
 * classification of the token sequence with constant-size look-around. No backtracking regex runs over
 * digit groups.
 */

export type PiiKind = 'email' | 'phone' | 'address' | 'postal_code' | 'salary';

export interface PiiPattern {
  kind: PiiKind;
  /** Global regex. */
  pattern: RegExp;
  /**
   * Optional post-check on the match; when it returns false the match is left as is. `text` and
   * `offset` give the surrounding context (the string being scanned and where the match starts).
   */
  accept?: (match: string, text?: string, offset?: number) => boolean;
}

/**
 * `text.replace(p.pattern, …)` honouring `p.accept` with the match's context. `replace` gets the
 * match; a rejected match is left as is.
 */
export function replacePattern(text: string, p: Pick<PiiPattern, 'pattern' | 'accept'>, replace: (match: string) => string): string {
  p.pattern.lastIndex = 0;
  return text.replace(p.pattern, (...args: unknown[]) => {
    const m = args[0] as string;
    let i = args.length - 1;
    // A regex with named groups passes the groups object last.
    if (typeof args[i] === 'object' && args[i] !== null) i -= 1;
    const whole = args[i] as string;
    const offset = args[i - 1] as number;
    return p.accept && !p.accept(m, whole, offset) ? m : replace(m);
  });
}

const ND = /\p{Nd}/u;

/** ASCII value of a `\p{Nd}` code point (Unicode guarantees decimal digits come in contiguous 0–9 runs). */
function digitValue(cp: number): number {
  // Runs of several consecutive 0–9 blocks exist; the position within the run modulo 10 is the value.
  let start = cp;
  while (ND.test(String.fromCodePoint(start - 1))) start -= 1;
  return (cp - start) % 10;
}

const digitCache = new Map<string, string>();
function foldDigit(ch: string): string {
  let v = digitCache.get(ch);
  if (v === undefined) {
    v = String(digitValue(ch.codePointAt(0)!));
    digitCache.set(ch, v);
  }
  return v;
}

const NON_ASCII_DIGIT = /(?![0-9])\p{Nd}/gu;
const DASHES = /[\p{Pd}‐-―−﹘﹣－]/gu;
const SPACES = /(?! )\p{Zs}/gu;
const FORMAT = /\p{Cf}/gu;

/** Normalization applied before PII matching (see the file header). */
export function normalizeForPii(text: string): string {
  return text
    .normalize('NFKC')
    .replace(FORMAT, '')
    .replace(NON_ASCII_DIGIT, foldDigit)
    .replace(DASHES, '-')
    .replace(SPACES, ' ');
}

// ---------------------------------------------------------------------------------------------------
// Email and phone (cloud and logs)

const STREET_SUFFIX =
  'street|st|avenue|ave|road|rd|boulevard|blvd|drive|lane|ln|court|ct|crescent|cres|way|place|pl|terrace|terr|parkway|pkwy|highway|hwy|circle|cir|square|sq|trail|trl|grove|rue|chemin';

const US_STATES =
  'AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC';

const digitCount = (s: string) => s.replace(/\D/g, '').length;

/** A separator between phone digit groups: `-`, `.`, `/`, `·` (optionally spaced) or a space. */
const PSEP = '(?:\\s?[-./·]\\s?|\\s)';

/** The local part is anchored at the start of its run, so a long run without `@` is scanned once. */
export const EMAIL_PATTERN: PiiPattern = {
  kind: 'email',
  pattern: /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.[\p{L}]{2,}/giu,
};

/** Currency right before a number ("$65000-70000", "CAD 65000"). */
const CURRENCY_BEFORE_RE = /(?:[$£€₹]|(?<!\p{L})(?:CAD|USD|EUR|GBP|PKR|INR|Rs\.?))\s?$/iu;
/** Currency or a pay period right after a number ("65000-75000 CAD", "90000-95000 per year"). */
const AMOUNT_AFTER_RE =
  /^\s?(?:[$£€₹]|(?:CAD|USD|EUR|GBP|PKR|INR|dollars?|rupees?|annually|salary)(?!\p{L})|(?:\/|per\s|an?\s)\s?(?:hour|hr|h|year|yr|annum|month|mo|week|wk|day)(?!\p{L}))/iu;

/**
 * B1-RB2-01: a "phone" with a currency in front of it or a currency / pay period after it is an
 * amount or a salary range (left to the salary logic: §4.5 keeps employer ranges intact).
 */
function isAmountContext(m: string, text?: string, offset?: number): boolean {
  if (text === undefined || offset === undefined) return false;
  const before = text.slice(Math.max(0, offset - 6), offset);
  const after = text.slice(offset + m.length, offset + m.length + 16);
  return CURRENCY_BEFORE_RE.test(before) || AMOUNT_AFTER_RE.test(after);
}

type Accept = NonNullable<PiiPattern['accept']>;

/** Wraps a phone post-check with the amount-context refusal. */
const phoneAccept =
  (check?: Accept): Accept =>
  (m, text, offset) =>
    !isAmountContext(m, text, offset) && (check ? check(m, text, offset) : true);

/** `+15 000 000 users`: a thousands-grouped count after a `+`, followed by a word (B1-RB2-01). */
function isPlusCount(m: string, text?: string, offset?: number): boolean {
  if (!/^\+\s?\d{1,3}([ ,.])\d{3}(?:\1\d{3})+$/.test(m)) return false;
  if (text === undefined || offset === undefined) return false;
  return /^\s+\p{L}/u.test(text.slice(offset + m.length, offset + m.length + 3));
}

/** `05/2019 - 06/21`, `01.2020 - 03.22`: a month/year range, not a trunk-0 phone (B1-RB2-01). */
const MONTH_YEAR_RANGE_RE =
  /^(?:0?[1-9]|1[0-2])[./-](?:(?:19|20)\d{2}|\d{2})\s?(?:-|to)?\s?(?:0?[1-9]|1[0-2])[./-](?:(?:19|20)\d{2}|\d{2})$/;

/**
 * NANP check (B1-RB2-01): area code and exchange start with 2–9, and a number whose groups are all
 * round (`200 300 4000`) is a count, not a phone. Rejects `100/200/1000 rps`.
 */
function plausibleNanp(m: string): boolean {
  const core = m.replace(/\s*(?:x|ext\.?)\s*\d{1,5}$/i, '');
  let groups: string[] = core.match(/\d+/g) ?? [];
  if (groups[0] === '1' && groups.length >= 4) groups = groups.slice(1);
  const [area = '', exchange = ''] = groups;
  if (!/^[2-9]/.test(area) || !/^[2-9]/.test(exchange)) return false;
  return !groups.every((g) => /^\d0+$/.test(g));
}

/** Phones with a `+` / `00` prefix or with separators (B1-RB03: never a bare digit run). */
export const PHONE_PATTERNS: readonly PiiPattern[] = [
  // International: "+" then 8–15 digits ("+44 20 7946 0958", "+92 300 1234567", "+14165550199").
  {
    kind: 'phone',
    pattern: /(?<![\w+])\+\s?\d(?:[\s./·()-]{0,3}\d){7,14}(?!\w)/gu,
    accept: phoneAccept((m, text, offset) => !isPlusCount(m, text, offset)),
  },
  // International with the "00" prefix ("0092 300 1234567", "0033 1 23 45 67 89"); needs a separator.
  {
    kind: 'phone',
    pattern: /(?<![\w+])00\s?[1-9](?:[\s./·()-]{0,3}\d){6,13}(?!\w)/gu,
    accept: phoneAccept((m) => /\D/.test(m)),
  },
  // NANP: "(416) 555-0199", "416.555.0199", "416 - 555 - 0199", "416/555/0199", "416·555·0199",
  // "416 555 01 99", "1-800-555-0100", with extensions.
  {
    kind: 'phone',
    pattern: new RegExp(
      `(?<![\\w+-])(?:1${PSEP})?(?:\\(\\d{3}\\)\\s?|\\d{3}${PSEP})\\d{3}${PSEP}(?:\\d{4}|\\d{2}${PSEP}\\d{2})(?:\\s*(?:x|ext\\.?)\\s*\\d{1,5})?(?![\\w-])`,
      'giu',
    ),
    accept: phoneAccept(plausibleNanp),
  },
  // National formats with a trunk 0 and separators: PK "0300 1234567", UK "020 7946 0958",
  // IN "011 2345 6789", FR "01 23 45 67 89" / "01.23.45.67.89". 10–11 digits, dates excluded.
  {
    kind: 'phone',
    pattern: new RegExp(`(?<![\\w+-])(?:\\(0\\d{1,4}\\)\\s?|0\\d{1,4}${PSEP})\\d{2,8}(?:${PSEP}\\d{2,4}){0,3}(?![\\w-])`, 'gu'),
    accept: phoneAccept((m) => {
      const n = digitCount(m);
      return n >= 10 && n <= 11 && !/^\d{1,2}[./-]\d{1,2}[./-](?:19|20)\d{2}\b/.test(m) && !MONTH_YEAR_RANGE_RE.test(m);
    }),
  },
  // Indian mobile without trunk: "98765 43210" (not "$65000-70000" / "65000-75000 CAD").
  { kind: 'phone', pattern: /(?<![\w+-])[6-9]\d{4}[\s-]\d{5}(?![\w-])/gu, accept: phoneAccept() },
];

/** Patterns the cloud redactor applies (plus the caller's Profile values). */
export const CLOUD_PII_PATTERNS: readonly PiiPattern[] = [EMAIL_PATTERN, ...PHONE_PATTERNS];

// ---------------------------------------------------------------------------------------------------
// Logs only: addresses, postal codes, bare phone digit runs

const ADDRESS_PATTERNS: readonly PiiPattern[] = [
  // Street address: "1200 Main Street", "55-B King St W", "Apt 4, 12 Queen's Rd", "Suite 300".
  {
    kind: 'address',
    pattern: new RegExp(
      `\\b\\d{1,6}(?:-?[A-Z]\\b)?(?:\\s?-\\s?\\d{1,6})?,?\\s+(?:[\\p{L}\\p{N}'.-]+\\s+){0,4}(?:${STREET_SUFFIX})\\b\\.?(?:\\s+(?:N|S|E|W|NE|NW|SE|SW|North|South|East|West)\\b)?`,
      'giu',
    ),
  },
  { kind: 'address', pattern: /\b(?:apt|apartment|suite|ste|unit)\.?\s*#?\s*\d+[A-Z]?\b/giu },
  { kind: 'address', pattern: /\bP\.?\s?O\.?\s*Box\s+\d+\b/giu },
  // Canadian postal code (A1A 1A1) and US ZIP+4 / "ST 12345".
  { kind: 'postal_code', pattern: /\b[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z][ -]?\d[ABCEGHJ-NPRSTV-Z]\d\b/giu },
  { kind: 'postal_code', pattern: /\b\d{5}-\d{4}\b/gu },
  { kind: 'postal_code', pattern: new RegExp(`\\b(?:${US_STATES})\\s+\\d{5}\\b`, 'gu') },
];

const BARE_PHONE_PATTERNS: readonly PiiPattern[] = [
  // NANP with optional separators ("4165550199").
  {
    kind: 'phone',
    pattern: /(?<![\w+-])(?:1\s?[.-]?\s?)?\(?\d{3}\)?\s?[.-]?\s?\d{3}\s?[.-]?\s?\d{4}(?:\s*(?:x|ext\.?)\s*\d{1,5})?(?![\w-])/giu,
  },
  // Trunk-0 national numbers without separators ("03001234567").
  {
    kind: 'phone',
    pattern: /(?<![\w+-])\(?0\d{1,4}\)?[\s-]?\d{2,8}(?:[\s-]\d{2,4}){0,2}(?![\w-])/gu,
    accept: (m) => {
      const n = digitCount(m);
      return n >= 10 && n <= 11;
    },
  },
];

/** Patterns the log redactor applies (a superset of the cloud's); generic salaries are added on top. */
export const LOG_PII_PATTERNS: readonly PiiPattern[] = [EMAIL_PATTERN, ...ADDRESS_PATTERNS, ...PHONE_PATTERNS, ...BARE_PHONE_PATTERNS];

// ---------------------------------------------------------------------------------------------------
// Number scanner (B1-RB01) and salary classification (B1-RB02 / B1-RB03)

export interface NumToken {
  /** First digit. */
  start: number;
  /** After the digits, group separators and decimals. */
  end: number;
  /** Value as written (groups joined, decimals applied). */
  value: number;
  /** Decimal reading of a single `.`/`,` group ("1.500" -> 1.5), else null. */
  alt: number | null;
  intDigits: number;
  grouped: boolean;
  /** 1, 1e3 (`k`) or 1e6 (`M`). */
  mult: number;
  /** After the `k`/`M` suffix (equals `end` when there is none). */
  multEnd: number;
}

const MULT_WORD_RE = /(?:thousand|grand|million)(?!\p{L})/iuy;

const isDigitAt = (s: string, i: number) => {
  const c = s.charCodeAt(i);
  return c >= 48 && c <= 57;
};
const WORD_CHAR = /[\p{L}\p{N}_]/u;
const isWordAt = (s: string, i: number) => i < s.length && WORD_CHAR.test(s[i]!);
const CURRENCY_CODE_RE = /(?:CAD|USD|EUR|GBP|PKR|INR)(?!\p{L})/iuy;
/** A currency code glued right after a `k`/`M` ("95kCAD"). */
const currencyCodeAt = (s: string, i: number) => {
  CURRENCY_CODE_RE.lastIndex = i;
  return CURRENCY_CODE_RE.test(s);
};

/**
 * Finds every number in `text` in one left-to-right pass: a digit run, then thousands groups
 * (`,` `.` space or `'` followed by exactly three digits; Indian lakh grouping `12,00,000`), then
 * decimals (`.` or `,` other than the group separator), then an optional `k`/`M` suffix.
 */
export function scanNumbers(text: string): NumToken[] {
  const out: NumToken[] = [];
  const n = text.length;
  // A failed lakh attempt from position p fails the same way from every later pair in its chain.
  let lakhFailUntil = -1;
  let i = 0;
  while (i < n) {
    if (!isDigitAt(text, i)) {
      i += 1;
      continue;
    }
    const start = i;
    let j = i;
    while (j < n && isDigitAt(text, j)) j += 1;
    const d0 = j - start;
    let k = j;
    let grouped = false;
    let sep = '';
    let groups = 0;

    if (d0 <= 2 && text[k] === ',' && start >= lakhFailUntil) {
      let m = k;
      let pairs = 0;
      while (text[m] === ',' && isDigitAt(text, m + 1) && isDigitAt(text, m + 2) && text[m + 3] === ',') {
        m += 3;
        pairs += 1;
      }
      if (pairs > 0 && isDigitAt(text, m + 1) && isDigitAt(text, m + 2) && isDigitAt(text, m + 3) && !isDigitAt(text, m + 4)) {
        k = m + 4;
        grouped = true;
        sep = ',';
        groups = pairs + 1;
      } else if (pairs > 0) {
        lakhFailUntil = m;
      }
    }
    if (!grouped && d0 <= 3) {
      const s = text[k];
      if (s === ',' || s === '.' || s === ' ' || s === "'") {
        while (text[k] === s && isDigitAt(text, k + 1) && isDigitAt(text, k + 2) && isDigitAt(text, k + 3) && !isDigitAt(text, k + 4)) {
          k += 4;
          groups += 1;
        }
        if (groups > 0) {
          grouped = true;
          sep = s;
        }
      }
    }

    let e = k;
    let frac = '';
    const dc = text[e];
    if ((dc === '.' || dc === ',') && dc !== sep && isDigitAt(text, e + 1)) {
      let f = e + 1;
      while (f < n && isDigitAt(text, f)) f += 1;
      frac = text.slice(e + 1, f);
      e = f;
    }

    const intText = text.slice(start, k);
    const intDigitsStr = grouped ? intText.replace(/\D/g, '') : intText;
    const value = Number(frac ? `${intDigitsStr}.${frac}` : intDigitsStr);
    const alt = grouped && groups === 1 && !frac && (sep === '.' || sep === ',') ? Number(intText.replace(sep, '.')) : null;

    let mult = 1;
    let multEnd = e;
    const p = text[e] === ' ' ? e + 1 : e;
    const mc = text[p];
    const isK = mc === 'k' || mc === 'K';
    // `k` glued to the next amount ("95K110K", B1-RB2-02) or to a currency code ("95kCAD", B1-RC04)
    // still reads as a multiplier.
    if ((isK || mc === 'm' || mc === 'M') && (!isWordAt(text, p + 1) || (isK && isDigitAt(text, p + 1)) || currencyCodeAt(text, p + 1))) {
      mult = isK ? 1e3 : 1e6;
      multEnd = p + 1;
    } else if (mc !== undefined && /[tgmTGM]/.test(mc)) {
      // "95 thousand", "95 grand", "1.2 million" (B1-RB2-02).
      MULT_WORD_RE.lastIndex = p;
      const w = MULT_WORD_RE.exec(text);
      if (w) {
        mult = /^m/i.test(w[0]) ? 1e6 : 1e3;
        multEnd = p + w[0].length;
      }
    }

    out.push({ start, end: e, value, alt, intDigits: intDigitsStr.length, grouped, mult, multEnd });
    i = e;
  }
  return out;
}

const PERIOD = '(?:hour|hr|h|year|yr|annum|annually|month|mo|week|wk|day)';
/** Currency before an amount, matched against the few characters in front of the token. */
const PREFIX_RE = /(?:(?<!\p{L})(?:CA|C|US|AU|A)?\$|£|€|₹|(?<!\p{L})(?:CAD|USD|EUR|GBP|PKR|INR|Rs\.?|RS\.?|rs\.?))\s?$/u;
const PREFIX_LOOKBACK = 8;
/** Currency after an amount ("95 000 $", "95k $ CA", "95,000 CAD", "250,000 rupees"). */
const SUFFIX_RE = /\s?(?:\$(?:\s?(?:CA|CAD|US|USD)(?!\p{L}))?|£|€|₹|(?:CAD|USD|EUR|GBP|PKR|INR|dollars?|rupees?)(?!\p{L}))/iuy;
/** Amount per period ("/hr", "per year", "a year", "an hour"). */
const PERIOD_RE = new RegExp(`\\s?(?:/|per\\s|an?\\s)\\s?${PERIOD}(?!\\p{L})`, 'iuy');
/** What may follow a bare "120k" for it to read as a salary (logs). */
const K_FOLLOW_RE = /\s*(?:-|to\b|\/|per\b|a year|annually|salary|base|\+|$)/iuy;
/** Between the two ends of a range. */
const RANGE_RE = /\s?(?:-|to|à|and|\/)\s?/uy;

interface Classified {
  tok: NumToken;
  /** Start of the currency prefix (== tok.start when none). */
  from: number;
  /** After suffix currency / period (>= tok.multEnd). */
  to: number;
  /** After the currency suffix only (where a range connector may start). */
  suffixEnd: number;
  context: boolean;
  /** Index of the next token when this one is the lower end of a range, else -1. */
  rangeNext: number;
  /** `k`/`M` taken from the other end of a range ("$95-110K"). */
  mult: number;
}

function stickyMatch(re: RegExp, text: string, at: number): number {
  re.lastIndex = at;
  const m = re.exec(text);
  return m ? m[0].length : 0;
}

function classify(text: string, toks: NumToken[]): Classified[] {
  const cs: Classified[] = toks.map((tok) => {
    const before = text.slice(Math.max(0, tok.start - PREFIX_LOOKBACK), tok.start);
    const pm = PREFIX_RE.exec(before);
    const from = pm ? tok.start - pm[0].length : tok.start;
    const sLen = stickyMatch(SUFFIX_RE, text, tok.multEnd);
    const suffixEnd = tok.multEnd + sLen;
    const pLen = stickyMatch(PERIOD_RE, text, suffixEnd);
    return { tok, from, to: suffixEnd + pLen, suffixEnd, context: Boolean(pm) || sLen > 0 || pLen > 0, rangeNext: -1, mult: tok.mult };
  });
  for (let i = 0; i + 1 < cs.length; i += 1) {
    const a = cs[i]!;
    const b = cs[i + 1]!;
    const gap = stickyMatch(RANGE_RE, text, a.suffixEnd);
    const at = a.suffixEnd + gap;
    if (gap > 0 && (at === b.from || at === b.tok.start)) {
      a.rangeNext = i + 1;
      // A shared k/M: "$95-110K", "95-110k".
      if (a.tok.mult === 1 && b.tok.mult > 1 && a.tok.intDigits <= 3 && !a.tok.grouped) a.mult = b.tok.mult;
      if (b.tok.mult === 1 && a.tok.mult > 1 && b.tok.intDigits <= 3 && !b.tok.grouped) b.mult = a.tok.mult;
    }
  }
  return cs;
}

export interface Span {
  start: number;
  end: number;
}

/** Generic salary shapes (logs). */
function genericSalary(text: string, c: Classified): boolean {
  if (c.context) return true;
  const t = c.tok;
  return t.mult === 1e3 && t.intDigits >= 2 && t.intDigits <= 3 && kFollows(text, t.multEnd);
}

function kFollows(text: string, at: number): boolean {
  K_FOLLOW_RE.lastIndex = at;
  return K_FOLLOW_RE.test(text);
}

const rangeEndLike = (t: NumToken) => t.grouped || (t.intDigits >= 5 && t.intDigits <= 7);
const kRangeEnd = (t: NumToken) => t.intDigits >= 2 && t.intDigits <= 3;

const isAmount = (v: number, amounts: readonly number[]) => amounts.some((a) => Math.abs(v - a) < 0.005);

/** A small bare number ("45", "95"): no currency, period or k/M. */
const bareSmall = (c: Classified) => c.mult === 1 && c.tok.intDigits < 4 && !c.context;

/** The token's value (or its decimal reading) times its multiplier is one of `amounts`. */
function valueMatches(c: Classified, amounts: readonly number[]): boolean {
  const t = c.tok;
  const candidates = t.alt === null ? [t.value] : [t.value, t.alt];
  return candidates.some((v) => isAmount(v * c.mult, amounts));
}

function matchesAmount(c: Classified, amounts: readonly number[]): boolean {
  // A small bare number is only the user's salary with a currency, period or k/M (or by the range
  // rules in findSalarySpans).
  return !bareSmall(c) && valueMatches(c, amounts);
}

// Number words (B1-RB2-02): "ninety-five thousand", "one hundred and ten grand", also fully
// hyphenated ("one-hundred-ten-thousand", B1-RC04).
const W_UNITS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const W_TEENS = ['ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const W_TENS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const W_VALUE = new Map<string, number>([
  ...W_UNITS.map((w, i): [string, number] => [w, i + 1]),
  ...W_TEENS.map((w, i): [string, number] => [w, i + 10]),
  ...W_TENS.map((w, i): [string, number] => [w, (i + 2) * 10]),
  ['a', 1],
]);
const W_N100 = `(?:(?:${W_TENS.join('|')})(?:[\\s-](?:${W_UNITS.join('|')}))?|${W_TEENS.join('|')}|${W_UNITS.join('|')})`;
const W_N1000 = `(?:(?:${W_UNITS.join('|')}|a)[\\s-]+hundred(?:[\\s-]+and)?(?:[\\s-]+${W_N100})?|${W_N100})`;
const WORD_AMOUNT_RE = new RegExp(`(?<!\\p{L})(${W_N1000})(?:\\s*(?:-|to|and)\\s*(${W_N1000}))?[\\s-]+(?:thousand|grand)(?!\\p{L})`, 'giu');

function wordsToNumber(words: string): number {
  let total = 0;
  for (const w of words.toLowerCase().split(/[\s-]+/)) {
    if (w === 'hundred') total *= 100;
    else total += W_VALUE.get(w) ?? 0;
  }
  return total;
}

/** Spans of number-word salaries ("ninety-five thousand") where either end is one of `amounts`. */
function findWordAmountSpans(text: string, amounts: readonly number[]): Span[] {
  if (!/thousand|grand/i.test(text)) return [];
  const spans: Span[] = [];
  WORD_AMOUNT_RE.lastIndex = 0;
  for (let m = WORD_AMOUNT_RE.exec(text); m; m = WORD_AMOUNT_RE.exec(text)) {
    const ends = [m[1], m[2]].filter((x): x is string => x !== undefined);
    if (ends.some((x) => isAmount(wordsToNumber(x) * 1e3, amounts))) spans.push({ start: m.index, end: m.index + m[0].length });
  }
  return spans;
}

/** Merges two ordered span lists into one ordered, non-overlapping list. */
function mergeSpans(a: readonly Span[], b: readonly Span[]): Span[] {
  const all = [...a, ...b].sort((x, y) => x.start - y.start);
  const out: Span[] = [];
  for (const s of all) {
    const last = out[out.length - 1];
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  return out;
}

/**
 * Spans of salary amounts in already-normalized `text`, in order and non-overlapping.
 * - `amounts` given (cloud): only amounts equal to one of them (the Profile salary range), in any
 *   common spelling: `95000`, `95,000`, `95 000`, `95.000`, `95k`, `$95K`, `95 000,00 $`, `CA$95,000`,
 *   `PKR 250,000`, `₹12,00,000`, ranges such as `95k-110k` / `$95-110K` (the whole range is masked).
 * - no `amounts` (logs): generic salary shapes (currency before/after, currency codes, per period,
 *   `120k` before a range/period/`+`, bare ranges of grouped or 5–7 digit amounts, k-ranges).
 */
export function findSalarySpans(text: string, amounts?: readonly number[]): Span[] {
  if (amounts && amounts.length === 0) return [];
  const words = amounts ? findWordAmountSpans(text, amounts) : [];
  if (!/\d/.test(text)) return words;
  const cs = classify(text, scanNumbers(text));
  const hit = cs.map((c) => (amounts ? matchesAmount(c, amounts) : genericSalary(text, c)));
  if (amounts) {
    // Ranges (B1-RB2-02): a bare small end takes its unit from the other end, so it is the user's
    // amount when the other end is ("45-55/hr", "95 - 110 thousand"); a bare range whose two ends
    // are both Profile amounts counts too ("expecting 45 to 55" for an hourly Profile).
    for (let i = 0; i < cs.length; i += 1) {
      const c = cs[i]!;
      const j = c.rangeNext;
      if (j < 0) continue;
      const d = cs[j]!;
      if (hit[i] && !hit[j] && bareSmall(d) && valueMatches(d, amounts)) hit[j] = true;
      else if (hit[j] && !hit[i] && bareSmall(c) && valueMatches(c, amounts)) hit[i] = true;
      else if (bareSmall(c) && bareSmall(d) && valueMatches(c, amounts) && valueMatches(d, amounts)) {
        hit[i] = true;
        hit[j] = true;
      }
    }
  } else {
    for (let i = 0; i < cs.length; i += 1) {
      const c = cs[i]!;
      if (c.rangeNext < 0) continue;
      const d = cs[c.rangeNext]!;
      if ((rangeEndLike(c.tok) && rangeEndLike(d.tok)) || ((c.tok.mult === 1e3 || d.tok.mult === 1e3) && kRangeEnd(c.tok) && kRangeEnd(d.tok))) {
        hit[i] = true;
        hit[c.rangeNext] = true;
      }
    }
  }
  const spans: Span[] = [];
  const push = (start: number, end: number) => {
    const last = spans[spans.length - 1];
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else spans.push({ start, end });
  };
  for (let i = 0; i < cs.length; i += 1) {
    const c = cs[i]!;
    const nextIdx = c.rangeNext;
    // Logs: either end being a salary makes the whole range one. Profile amounts (cloud): the whole
    // range only when both ends match, else just the matching end, so "$95k to $3M" keeps "$3M"
    // (B1-RB2-01).
    const whole = nextIdx >= 0 && (amounts ? hit[i] && hit[nextIdx] : hit[i] || hit[nextIdx]);
    if (whole) {
      push(c.from, cs[nextIdx]!.to);
      hit[nextIdx] = true;
    } else if (hit[i]) {
      push(c.from, c.to);
    }
  }
  return words.length > 0 ? mergeSpans(spans, words) : spans;
}

/** Replaces `spans` (ordered, non-overlapping) in `text`. */
export function replaceSpans(text: string, spans: readonly Span[], replacement: (match: string) => string): string {
  if (spans.length === 0) return text;
  let out = '';
  let at = 0;
  for (const s of spans) {
    out += text.slice(at, s.start) + replacement(text.slice(s.start, s.end));
    at = s.end;
  }
  return out + text.slice(at);
}

export interface ReplacePiiOptions {
  patterns?: readonly PiiPattern[];
  /** Generic salary shapes (logs) unless `salaryAmounts` is given; `false` skips salaries. */
  salary?: boolean;
  salaryAmounts?: readonly number[];
}

/** Applies the log pattern set (or `options.patterns`) and then salary spans to already-normalized text. */
export function replacePii(
  text: string,
  replace: (kind: PiiKind, match: string) => string,
  options: ReplacePiiOptions = {},
): string {
  let out = text;
  for (const p of options.patterns ?? LOG_PII_PATTERNS) {
    out = replacePattern(out, p, (m) => replace(p.kind, m));
  }
  if (options.salary !== false) {
    out = replaceSpans(out, findSalarySpans(out, options.salaryAmounts), (m) => replace('salary', m));
  }
  return out;
}
