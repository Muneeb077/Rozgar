/**
 * Numeric claims in a text (grounding verifier): digits with their unit, currency and `+`, and
 * number words (`four`, `twice`, `tripled`, `a thousand`). `12,000` = `12k` = `12 thousand`;
 * `1.2M` = `1.2 million` = `1,200,000`; `95%` = `95 percent`. Digits of any script count (`٥٠` = 50).
 * A claim is supported only by a source number with the same value and unit; a currency or `+` in the
 * claim needs one in the source (`200 users` does not support `$200` or `200+`).
 *
 * Round 6 (B2-G02, user decision 2026-11-17): **number + noun class.** A plain count also carries the
 * class of the noun after it (`kind`): a time unit (`12 years`, `twelve months`, `3-year`), people
 * (`12 analysts`, `200 users`), or things (`3 repositories`, `48 unit tests`). A count is supported only
 * by a source number of the same class (the same time unit for durations), so "12 analysts" never
 * grounds "12 years of experience" and "3 repositories" never grounds "3 years". A bare count
 * ("Beacon 3.0", "over 12") is supported by any source count that is not a duration.
 */
import { canon } from './text';

export type NumUnit = '' | '%' | 'x' | 'ms' | 's' | 'h';

export interface NumClaim {
  value: number;
  unit: NumUnit;
  currency: boolean;
  plus: boolean;
  /** As written (for the issue detail). */
  raw: string;
  /** A bare 4-digit year (1950–2099). */
  year: boolean;
  /**
   * Round 6: the noun class after a plain count: `time:<unit>` (`time:year`), `people:<sub-class>`
   * (M3-0a: `people:team` / `people:served` / `people:staff` / `people:any`), `thing`, or
   * `bare` (no noun before the end of the clause). Only set for counts (no unit, currency or year).
   */
  kind?: NumKind;
}

export type NumKind = `time:${string}` | `people:${string}` | 'thing' | 'bare';

/** Time units after a count (singular form). */
const TIME_UNITS: Readonly<Record<string, string>> = {
  year: 'year', years: 'year', yr: 'year', yrs: 'year', y: 'year', month: 'month', months: 'month', mo: 'month', mos: 'month',
  week: 'week', weeks: 'week', wk: 'week', wks: 'week', day: 'day', days: 'day', decade: 'decade', decades: 'decade',
  quarter: 'quarter', quarters: 'quarter', semester: 'semester', semesters: 'semester', minute: 'minute', minutes: 'minute',
  min: 'minute', mins: 'minute', night: 'night', nights: 'night', weekend: 'weekend', weekends: 'weekend', sprint: 'sprint', sprints: 'sprint',
};
/**
 * Nouns for people after a count, by sub-class (M3-0a, B2-H02): a count of one kind of people never
 * grounds another ("12 analysts" does not back "12 engineers" or "12 clients").
 * - `team`: the people the user works with or leads (team-size nouns);
 * - `served`: the people a product or service is for (users, customers, students …);
 * - `staff`: other roles inside an organisation (analysts, staff, agents, nurses …);
 * - `any`: generic nouns ("12 people"): backed by a count of any sub-class, but never back one.
 */
const PEOPLE_CLASSES: Readonly<Record<'team' | 'served' | 'staff' | 'any', readonly string[]>> = {
  team: [
    'engineer', 'engineers', 'developer', 'developers', 'designer', 'designers', 'tester', 'testers', 'intern', 'interns',
    'teammate', 'teammates', 'colleague', 'colleagues', 'contributor', 'contributors', 'researcher', 'researchers',
    'scientist', 'scientists', 'mentee', 'mentees', 'report', 'reports', 'hire', 'hires', 'reviewer', 'reviewers', 'peer',
    'peers', 'manager', 'managers', 'leader', 'leaders', 'founder', 'founders', 'fte', 'ftes', 'headcount', 'head', 'heads',
    'hands', 'member', 'members',
  ],
  served: [
    'user', 'users', 'customer', 'customers', 'client', 'clients', 'subscriber', 'subscribers', 'visitor', 'visitors',
    'merchant', 'merchants', 'shopper', 'shoppers', 'buyer', 'buyers', 'seller', 'sellers', 'driver', 'drivers', 'rider',
    'riders', 'guest', 'guests', 'player', 'players', 'patient', 'patients', 'learner', 'learners', 'student', 'students',
    'attendee', 'attendees', 'participant', 'participants', 'child', 'children', 'kid', 'kids', 'adult', 'adults', 'family',
    'families', 'citizen', 'citizens', 'resident', 'residents', 'partner', 'partners', 'vendor', 'vendors',
  ],
  staff: [
    'analyst', 'analysts', 'staff', 'employee', 'employees', 'agent', 'agents', 'representative', 'representatives',
    'operator', 'operators', 'technician', 'technicians', 'nurse', 'nurses', 'doctor', 'doctors', 'teacher', 'teachers',
    'tutor', 'tutors', 'officer', 'officers', 'admin', 'admins', 'stakeholder', 'stakeholders', 'annotator', 'annotators',
    'cook', 'cooks', 'volunteer', 'volunteers', 'professional', 'professionals',
  ],
  any: ['people', 'person', 'persons', 'individual', 'individuals'],
};
const PEOPLE: ReadonlyMap<string, string> = new Map(
  Object.entries(PEOPLE_CLASSES).flatMap(([cls, nouns]) => nouns.map((n) => [n, cls] as const)),
);
/** Words skipped when looking for the noun after a count ("12 of the analysts", "2 to 4 players"). */
const COUNT_SKIP = new Set(['of', 'the', 'my', 'our', 'their', 'and', 'or', 'to', 'more', 'than', 'nearly', 'about', 'around', 'roughly', 'plus']);
/** Words that end the counted noun phrase ("30 tickets a day", "12 analysts over 12 years", "3 repositories in 2 years"). */
const COUNT_END = new Set(['a', 'an', 'per', 'each', 'every', 'in', 'for', 'with', 'across', 'at', 'by', 'from', 'on', 'into', 'over', 'during', 'within', 'while', 'that', 'which', 'who', 'through', 'using', 'via', 'after', 'before', 'since', 'until']);

/** The noun class of the clause that follows a count at offset `end` of the canonical text `c`. */
function kindAfter(c: string, end: number): NumKind {
  const rest = c.slice(end, end + 120);
  const clause = rest.split(/[,;:!?()[\]\n]|\.(?!\d)/)[0] ?? '';
  const ws: string[] = [];
  for (const m of clause.matchAll(/[a-z]+/g)) {
    const w = m[0];
    if (COUNT_END.has(w)) break;
    if (COUNT_SKIP.has(w) || WORD_NUMBERS[w] !== undefined) continue;
    ws.push(w);
    if (ws.length === 3) break;
  }
  for (const w of ws) {
    if (TIME_UNITS[w] !== undefined) return `time:${TIME_UNITS[w]}`;
    const cls = PEOPLE.get(w);
    if (cls !== undefined) return `people:${cls}`;
  }
  return ws.length > 0 ? 'thing' : 'bare';
}

const NUM_RE =
  /(?<![\p{L}\p{N}.,])(\$|cad\s?\$|us\$|c\$|€|£)?\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?:\s?(%|percent|per cent|x|×|k|thousand|m|mm|million|b|bn|billion|ms|milliseconds?|seconds?|secs?|s|hours?|hrs?|h))?(\+)?(?![\p{L}\p{N}])/gu;

const MULT: Record<string, number> = {
  k: 1e3, thousand: 1e3, m: 1e6, mm: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9,
};

function unitOf(u: string | undefined): { unit: NumUnit; mult: number } {
  if (!u) return { unit: '', mult: 1 };
  if (u === '%' || u.startsWith('per')) return { unit: '%', mult: 1 };
  if (u === 'x' || u === '×') return { unit: 'x', mult: 1 };
  if (MULT[u] !== undefined) return { unit: '', mult: MULT[u] };
  if (u === 'ms' || u.startsWith('milli')) return { unit: 'ms', mult: 1 };
  if (u === 's' || u.startsWith('sec')) return { unit: 's', mult: 1 };
  return { unit: 'h', mult: 1 };
}

const WORD_NUMBERS: Readonly<Record<string, number>> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  dozen: 12, dozens: 12, hundred: 100, hundreds: 100, thousand: 1000, thousands: 1000, million: 1e6, millions: 1e6, billion: 1e9, billions: 1e9,
};
const WORD_MULTIPLIERS: Record<string, number> = {
  twice: 2, double: 2, doubled: 2, doubling: 2, triple: 3, tripled: 3, tripling: 3, quadrupled: 4, quadruple: 4,
  tenfold: 10, halved: 0.5, halving: 0.5,
};

const MAGNITUDES = new Set(['hundred', 'thousand', 'million', 'billion']);

export function extractNumbers(text: string): NumClaim[] {
  // `canon` folds every Unicode decimal digit to ASCII first (B2-B03).
  const c = canon(text);
  const out: NumClaim[] = [];
  /** Character ranges already read as a number with its unit (`$2 million`): not read again as words. */
  const spans: [number, number][] = [];
  for (const m of c.matchAll(NUM_RE)) {
    spans.push([m.index, m.index + m[0].length]);
    const [raw, cur, digits, u, plus] = m;
    const { unit, mult } = unitOf(u);
    const base = Number(digits!.replace(/,/g, ''));
    if (!Number.isFinite(base)) continue;
    const value = base * mult;
    const year = unit === '' && cur === undefined && /^\d{4}$/.test(digits!) && base >= 1950 && base <= 2099;
    const claim: NumClaim = { value, unit, currency: cur !== undefined, plus: plus !== undefined, raw: raw.trim(), year };
    if (unit === '' && cur === undefined && !year) claim.kind = kindAfter(c, m.index + m[0].length);
    out.push(claim);
  }
  let prev: { word: string; end: number; claim: NumClaim | null } | null = null;
  for (const m of c.matchAll(/\b([a-z]+)\b/g)) {
    const w = m[1]!;
    const before = prev;
    prev = { word: w, end: m.index + w.length, claim: null };
    if (spans.some(([a, b]) => m.index >= a && m.index < b)) continue;
    if (WORD_NUMBERS[w] !== undefined) {
      const adjacent = before !== null && /^\s+$/.test(c.slice(before.end, m.index));
      // "two thousand" is one number (2,000); "a thousand" / "one thousand" is 1,000.
      if (MAGNITUDES.has(w) && adjacent && before.claim && !MAGNITUDES.has(before.word) && before.claim.unit === '' && before.claim.value < 100) {
        before.claim.value *= WORD_NUMBERS[w];
        before.claim.raw = `${before.claim.raw} ${w}`;
        if (before.claim.kind !== undefined) before.claim.kind = kindAfter(c, m.index + w.length);
        prev.claim = before.claim;
        continue;
      }
      const claim: NumClaim = { value: WORD_NUMBERS[w], unit: '', currency: false, plus: false, raw: w, year: false };
      claim.kind = kindAfter(c, m.index + w.length);
      out.push(claim);
      prev.claim = claim;
    } else if (WORD_MULTIPLIERS[w] !== undefined) {
      out.push({ value: WORD_MULTIPLIERS[w], unit: 'x', currency: false, plus: false, raw: w, year: false });
    }
  }
  return out;
}

const close = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

/** A token that is only a number with an optional unit (`12k`, `1.2M`, `800ms`, `3x`, `200+`): the number checks own it. */
export function isNumberToken(token: string): boolean {
  return /^\d[\d.,]*(?:%|x|k|m|mm|b|bn|ms|s|h)?\+?$/i.test(token);
}

/** True for a number word (`twelve`, `dozen`, `twice`): the number checks own it. */
export const isNumberWord = (w: string): boolean => WORD_NUMBERS[w] !== undefined || WORD_MULTIPLIERS[w] !== undefined;

/**
 * Round 6 (B2-G02): the claim's noun class is compatible with the source number's. A duration needs a
 * source duration of the same unit; things and bare counts back each other. People need people of the
 * same sub-class (M3-0a, B2-H02); a generic "people" claim is backed by any count of people.
 */
function sameKind(claim: NumKind | undefined, src: NumKind | undefined): boolean {
  if (claim === undefined) return true;
  const people = (k: NumKind) => k.startsWith('people:');
  if (src === undefined) return !claim.startsWith('time:') && !people(claim);
  if (claim.startsWith('time:') || src.startsWith('time:')) return claim === src;
  if (people(claim) || people(src)) return people(claim) && people(src) && (claim === 'people:any' || claim === src);
  if (claim === 'bare') return src === 'bare' || src === 'thing';
  return true;
}

/** True if `claim` is backed by one of `source`. */
export function supported(claim: NumClaim, source: readonly NumClaim[]): boolean {
  return source.some(
    (s) =>
      close(s.value, claim.value) &&
      s.unit === claim.unit &&
      (!claim.currency || s.currency) &&
      (!claim.plus || s.plus) &&
      sameKind(claim.kind, s.kind),
  );
}

/** The claims of `text` not backed by `source`. */
export function unsupportedNumbers(text: string, source: string): NumClaim[] {
  const src = extractNumbers(source);
  return extractNumbers(text).filter((c) => !supported(c, src));
}
