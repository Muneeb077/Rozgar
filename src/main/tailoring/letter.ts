/**
 * Cover-letter framing (round 4, user decision 2026-11-17; hardened in round 5). Pure, no AI.
 *
 * Code writes the salutation, the opening line, the optional relocation line and the closing from
 * the fixed templates below. These are the only places the posting's company name, job title and
 * location appear outside a cited sentence; the AI writes cited body sentences only (draft-check.ts),
 * and the user's own motivation text is inserted by code (`motivationParagraph`). The variant is
 * picked from the job id, so the same job always gets the same framing.
 *
 * Posting values are untrusted. Round 5 (B2-E01): a value enters the framing only when it matches a
 * strict name format (`postingValue`), checked before any cleanup; anything else gets the generic
 * wording ("Dear Hiring Manager,", "this position", "your team"). The letter is plain text (the
 * `cover_letter_txt` artifact, the form's text field, a Gmail draft body); a future PDF/LaTeX
 * renderer must escape it like any other text.
 */
import type { Profile } from '../../shared/contracts/application';
import type { JobRecord } from '../../shared/contracts/job';
import { clean } from './text';

export interface LetterFraming {
  salutation: string;
  opening: string;
  /** Only when the Profile says the user is willing to relocate to the posting's city. */
  relocation: string | null;
  closing: string;
  signOff: string;
}

/** Any control, format, line or paragraph separator character (incl. NEL, VT, U+2028/2029, bidi, zero-width). */
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
/** First/second-person, clause and relationship words: a posting value that has one is a sentence, not a name (B2-E01). */
const CLAIM_TOKENS = new Set([
  'i', 'me', 'my', 'mine', 'myself', 'we', 'our', 'ours', 'us', 'you', 'your', 'yours', 'where', 'which', 'who', 'whom',
  'whose', 'since', 'because', 'employer', 'employers', 'employed', 'employee', 'applicant', 'candidate', 'former',
  'formerly', 'previously', 'currently', 'citizen', 'resident', 'hold', 'holds', 'held', 'worked',
]);
/** Abbreviations that may end with a dot inside a value ("St. John's", "Acme Inc."). */
const DOT_ABBREVIATIONS = new Set(['st', 'ste', 'mt', 'ft', 'inc', 'co', 'ltd', 'corp', 'jr', 'sr', 'bros', 'intl', 'assn']);
/** Abbreviations that may be followed by more words ("St. John's"); the rest only end the value ("Acme Inc."). */
const LEADING_ABBREVIATIONS = new Set(['st', 'ste', 'mt', 'ft']);
/** Round 6 (B2-G07): leading abbreviations of a job title ("Sr. Software Engineer", "Jr. Developer"). */
const TITLE_LEADING_ABBREVIATIONS = new Set(['sr', 'jr']);
/** Round 6 (B2-G07): a trailing Roman level of a job title ("Software Engineer I" … "V"). */
const TITLE_LEVEL = /^(?:I|II|III|IV|V)$/;

/**
 * Round 5 (B2-E01, user decision 2026-11-17): a posting value usable in the framing, or null (the
 * generic wording is used). Strict format, checked **before** any cleanup:
 * - no control or format character of any kind (a NEL, VT, U+2028 or zero-width space is refused, not removed);
 * - only letters that pass the foreign-letter rule (Latin), digits, spaces and `& . - '` (`extra`: the
 *   title may also use `/ + #`), so no commas, brackets, colons, dashes other than `-`, or sentence
 *   punctuation of any script (`。 ։ ۔ ，` …);
 * - a `-` joins words only (never a spaced clause separator), a `.` only ends an abbreviation
 *   ("Inc.", "St.") or sits inside a dotted token ("Node.js", "I.B.M.", ".NET");
 * - no first/second-person, clause or relationship word ("I", "my", "where", "since", "employer");
 * - at most `maxWords` words and `maxChars` characters.
 */
export function postingValue(v: string | null | undefined, maxWords: number, maxChars: number, extra = '', title = false): string | null {
  if (typeof v !== 'string' || CONTROL_OR_FORMAT.test(v)) return null;
  const s = v.normalize('NFKC').replace(/ +/g, ' ').trim();
  if (s === '' || s.length > maxChars) return null;
  const allowed = new RegExp(`^[\\p{L}\\p{N} &.'’\\-${extra.replace(/[\\\]^-]/g, '\\$&')}]+$`, 'u');
  if (!allowed.test(s)) return null;
  if ([...s.matchAll(/\p{L}/gu)].some((m) => m[0].codePointAt(0)! > 0x17f)) return null;
  const parts = s.split(' ');
  if (parts.length > maxWords) return null;
  for (const [i, part] of parts.entries()) {
    // "-" joins words: never at an edge of a word ("Acme - x", "Acme- x").
    if (/^-|-$|--/.test(part)) return null;
    if (part.includes('.')) {
      const abbrev = /^([\p{L}]+)\.$/u.exec(part);
      const dotted = /^(?:\p{L}\.){2,}$/u.test(part) || /^\.?[\p{L}\p{N}]+(?:\.(?:\p{Ll}+|\p{Lu}{2,}|\p{N}+))+$/u.test(part) || /^\.(?:NET|net)$/u.test(part);
      if (abbrev && DOT_ABBREVIATIONS.has(abbrev[1]!.toLowerCase())) {
        const ab = abbrev[1]!.toLowerCase();
        const leading = LEADING_ABBREVIATIONS.has(ab) || (title && TITLE_LEADING_ABBREVIATIONS.has(ab));
        if (i < parts.length - 1 && !(i === 0 && leading)) return null;
      } else if (!dotted) return null;
    }
    // B2-G07: a final Roman level after a title word is not the pronoun "I".
    if (title && i > 0 && i === parts.length - 1 && TITLE_LEVEL.test(part) && /^\p{L}+$/u.test(parts[i - 1]!)) continue;
    for (const t of part.toLowerCase().replace(/\.$/, '').split(/[-'’/]+/)) if (CLAIM_TOKENS.has(t)) return null;
  }
  return s;
}

/** Separators after which a job title only adds detail ("Software Engineer - Payments", "…, Backend", "… (Remote)", "… | Toronto"). */
const TITLE_SEPARATOR = / [-–—] |,|\(|\|/u;

/**
 * M3-0a (B2-14): the job title for the framing. The full title when it passes the strict format;
 * otherwise the part before the first ` - `, `,`, `(` or `|` (also a spaced en/em dash), when that
 * part passes the same strict format by itself. A control or format character anywhere in the
 * title still refuses it (checked on the whole value, before any cut).
 */
export function framingTitle(v: string | null | undefined): string | null {
  const full = postingValue(v, 10, 120, '/+#', true);
  if (full !== null || typeof v !== 'string' || CONTROL_OR_FORMAT.test(v)) return full;
  const m = TITLE_SEPARATOR.exec(v.normalize('NFKC'));
  if (!m || m.index === 0) return null;
  return postingValue(v.normalize('NFKC').slice(0, m.index), 10, 120, '/+#', true);
}

/** The signer's name (the user's own Profile/resume value): no line or control characters, length-capped. */
function signerName(v: string): string | null {
  if (CONTROL_OR_FORMAT.test(v)) return null;
  const s = clean(v).replace(/\s+/g, ' ').trim();
  if (s === '' || s.length > 120 || s.split(' ').length > 8 || /[<>{}\\`|]/.test(s)) return null;
  return s;
}

const OPENINGS = [
  (role: string, at: string, place: string) => `I am writing to apply for ${role}${at}${place}.`,
  (role: string, at: string, place: string) => `I am excited to apply for ${role}${at}${place}.`,
  (role: string, at: string, place: string) => `Please accept my application for ${role}${at}${place}.`,
] as const;

const CLOSINGS = [
  (company: string) => `Thank you for considering my application. I would welcome the chance to discuss how I could contribute to ${company}.`,
  (company: string) => `Thank you for your time and consideration. I look forward to the opportunity to speak with ${company} about this role.`,
  (company: string) => `Thank you for reviewing my application. I would be glad to talk about how my experience could help ${company}.`,
] as const;

/** The posting's place for the framing: "City, PROV", or the city alone; null for remote or unknown. */
function placeOf(job: Pick<JobRecord, 'city' | 'province' | 'remote'>): { city: string; display: string } | null {
  if (job.remote === 'remote_ca') return null;
  const city = postingValue(job.city, 6, 60);
  if (!city) return null;
  const prov = typeof job.province === 'string' && /^(?:AB|BC|MB|NB|NL|NS|NT|NU|ON|PE|QC|SK|YT)$/.test(job.province) ? job.province : null;
  return { city, display: prov ? `${city}, ${prov}` : city };
}

/** The framing for one job. `name` is the signer (Profile name, or the resume's contact name). */
export function letterFraming(job: Pick<JobRecord, 'id' | 'companyName' | 'title' | 'city' | 'province' | 'remote'>, profile: Pick<Profile, 'relocation' | 'contact'>, name: string): LetterFraming {
  const company = postingValue(job.companyName, 6, 100);
  const title = framingTitle(job.title);
  const place = placeOf(job);
  const variant = Math.abs(Math.trunc(Number.isFinite(job.id) ? job.id : 0)) % OPENINGS.length;

  const role = title ? `the ${title} position` : 'this position';
  const opening = OPENINGS[variant]!(role, company ? ` at ${company}` : '', place ? ` in ${place.display}` : '');

  let relocation: string | null = null;
  const r = profile.relocation;
  const home = clean(profile.contact.city).trim().toLowerCase();
  if (place && r.willing === true && home !== place.city.toLowerCase()) {
    const listed = r.locations.length === 0 || r.locations.some((l) => clean(l).trim().toLowerCase().split(/\s*,\s*/)[0] === place.city.toLowerCase());
    if (listed) relocation = `I am willing to relocate to ${place.city} for this role.`;
  }

  return {
    salutation: company ? `Dear ${company} Hiring Team,` : 'Dear Hiring Manager,',
    opening,
    relocation,
    closing: CLOSINGS[variant]!(company ?? 'your team'),
    signOff: ['Sincerely,', signerName(name) ?? ''].join('\n').trim(),
  };
}

/** Longest motivation paragraph inserted into a letter (characters). */
const MAX_MOTIVATION_CHARS = 700;

/**
 * Round 5: the user's saved motivation text (`Profile.letterMotivation`) as a letter paragraph. Code
 * only: NFKC, invisible/control characters removed, whitespace collapsed, and trimmed at a sentence
 * boundary to at most `MAX_MOTIVATION_CHARS` (a single over-long sentence is left out). Null when
 * nothing is saved. The AI never writes or sees it.
 */
export function motivationParagraph(text: string | null | undefined): string | null {
  if (typeof text !== 'string') return null;
  const s = clean(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (s === '') return null;
  if (s.length <= MAX_MOTIVATION_CHARS) return s;
  let out = '';
  for (const sentence of s.split(/(?<=[.!?])\s+/)) {
    const next = out === '' ? sentence : `${out} ${sentence}`;
    if (next.length > MAX_MOTIVATION_CHARS) break;
    out = next;
  }
  return out === '' ? null : out;
}

/**
 * The full letter: framing around the checked body paragraphs and the user's motivation paragraph.
 * Empty when no body sentence survived the checks (a letter is never framing and motivation alone).
 */
export function assembleLetter(framing: LetterFraming, bodyParagraphs: readonly string[], motivation: string | null = null): string {
  const body = bodyParagraphs.map((p) => p.trim()).filter((p) => p !== '');
  if (body.length === 0) return '';
  const intro = framing.relocation ? `${framing.opening} ${framing.relocation}` : framing.opening;
  return [framing.salutation, intro, ...body, ...(motivation ? [motivation] : []), framing.closing, framing.signOff].join('\n\n');
}
