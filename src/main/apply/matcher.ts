/**
 * Label matching (M2-3): which value, if any, goes into a form field.
 *
 * Order, first hit wins:
 * 1. **Profile fields** by label pattern (name, email, phone, location, links, work authorization,
 *    sponsorship, salary, notice period, relocation, EEO/self-ID). Confidence 1.
 * 2. **Screening answers** of this application, then the profile's saved answers: exact normalized
 *    question → confidence 1; otherwise the best token-Dice similarity, used only when
 *    ≥ {@link ANSWER_FILL_THRESHOLD}. Below that the field stays blank and is listed for the user,
 *    with the closest question as a suggestion when ≥ {@link ANSWER_SUGGEST_THRESHOLD}. A fuzzy
 *    match never crosses distinct terms (B2-A04): when the two questions name different
 *    technologies (lexicon terms) or differ in a negation (`not`, `no`, `never`, `un-`/`non-`, ...),
 *    the stored answer is at most a suggestion. The same check applies to exact (normalized)
 *    matches, and different numbers count as distinct ("at least 5" vs "at least 3"; B2-FA01/FA02).
 *
 * Choices (select/radio/combobox/yes-no) are only picked when exactly one option matches the
 * intent; otherwise blank. EEO/self-ID answers come only from the Profile, whose default is
 * "prefer not to say"; questions the Profile has no field for (sexual orientation, neurodiversity,
 * ...) also get "prefer not to say" when the form offers it. Nothing here guesses.
 */
import type { Profile, Province } from '../../shared/contracts';
import { distinctTerms, labelSimilarity, normalizeLabel } from './text';

export const ANSWER_FILL_THRESHOLD = 0.8;
export const ANSWER_SUGGEST_THRESHOLD = 0.5;

export type ChoiceIntent =
  | { kind: 'yes' }
  | { kind: 'no' }
  | { kind: 'prefer_not' }
  | { kind: 'gender'; value: 'woman' | 'man' | 'non_binary' }
  | { kind: 'text'; text: string };

/** What to put in a field. `text` for free-text fields; `choice` for options; either may be absent. */
export interface FieldIntent {
  key: string;
  source: 'profile' | 'answer';
  confidence: number;
  /** For a matched answer: the stored question it came from. */
  matchedQuestion?: string;
  text?: string;
  choice?: ChoiceIntent;
}

export interface AnswerCandidate {
  question: string;
  answer: string;
}

export type MatchOutcome =
  | { status: 'matched'; intent: FieldIntent }
  /** The label is recognised but the Profile has no value for it (e.g. sponsorship not answered). */
  | { status: 'no_value'; key: string }
  | { status: 'unmatched'; suggestion?: { question: string; confidence: number } };

export const PROVINCE_NAMES: Readonly<Record<Province, string>> = {
  AB: 'Alberta',
  BC: 'British Columbia',
  MB: 'Manitoba',
  NB: 'New Brunswick',
  NL: 'Newfoundland and Labrador',
  NS: 'Nova Scotia',
  NT: 'Northwest Territories',
  NU: 'Nunavut',
  ON: 'Ontario',
  PE: 'Prince Edward Island',
  QC: 'Quebec',
  SK: 'Saskatchewan',
  YT: 'Yukon',
};

type Rule = { key: string; re: RegExp; value: (p: Profile, label: string) => Omit<FieldIntent, 'key' | 'source' | 'confidence'> | null };

const yesNo = (b: boolean | null): ChoiceIntent | null => (b === null ? null : { kind: b ? 'yes' : 'no' });
const textOf = (s: string | null | undefined) => (s ? { text: s } : null);
const yesNoPreferNot = (v: 'yes' | 'no' | 'prefer_not'): ChoiceIntent => ({ kind: v });

/** "Toronto, Ontario, Canada"; null without a city. */
export function locationText(p: Profile): string | null {
  const { city, province } = p.contact;
  if (!city) return null;
  return province ? `${city}, ${PROVINCE_NAMES[province]}, Canada` : city;
}

function salaryText(p: Profile): string | null {
  const s = p.salary;
  if (!s) return null;
  const fmt = (n: number) => `$${n.toLocaleString('en-CA')}`;
  const per = s.period === 'year' ? 'per year' : 'per hour';
  return s.min === s.max ? `${fmt(s.min)} CAD ${per}` : `${fmt(s.min)}–${fmt(s.max)} CAD ${per}`;
}

const AUTHORIZED: ReadonlySet<Profile['workAuthorization']> = new Set(['citizen', 'permanent_resident', 'open_work_permit']);

/**
 * Work questions about another country: the Profile's work authorization is for Canada only, so
 * these stay blank for the user.
 */
const OTHER_COUNTRY = /\b(united states|u s a?|usa|us|america|american|uk|united kingdom|britain|europe|european union|eu|australia|india|mexico)\b/;

const EEO_PREFER_NOT = { choice: { kind: 'prefer_not' } as ChoiceIntent };

/**
 * Ordered: more specific rules first (sponsorship before work authorization, EEO before generic
 * "identify" questions). Patterns run on the normalized label.
 */
const RULES: readonly Rule[] = [
  { key: 'first_name', re: /^(legal |preferred )?first name$|^given name$/, value: (p) => textOf(p.contact.firstName) },
  { key: 'last_name', re: /^(legal )?(last|family) name$|^surname$/, value: (p) => textOf(p.contact.lastName) },
  {
    key: 'full_name',
    re: /^(full |legal |your )?name$|^full legal name$/,
    value: (p) => textOf([p.contact.firstName, p.contact.lastName].filter(Boolean).join(' ')),
  },
  { key: 'email', re: /^(your )?e ?mail( address)?$/, value: (p) => textOf(p.contact.email) },
  { key: 'phone', re: /^(phone|mobile|cell|telephone)( phone)?( number)?$/, value: (p) => textOf(p.contact.phone) },
  { key: 'linkedin', re: /^linkedin( profile)?( url| link)?$|^linkedin profile url$/, value: (p) => textOf(p.links.linkedin) },
  { key: 'github', re: /^git ?hub( profile)?( url| link)?$/, value: (p) => textOf(p.links.github) },
  {
    key: 'portfolio',
    re: /^(portfolio|personal website|personal site|website)( url| link)?$/,
    value: (p) => textOf(p.links.portfolio),
  },
  { key: 'other_website', re: /^other (website|link|url)( url)?$/, value: (p) => textOf(p.links.other[0]) },
  {
    key: 'location',
    re: /^(current )?location( city)?$|^city$|^(current )?city (and|&)? ?(province|country)$|^city country in which you are currently located$|^where are you (currently )?(located|based)$|^what is the location where you (currently|permanently) reside$/,
    value: (p) => textOf(locationText(p)),
  },
  {
    key: 'country',
    re: /^(current )?country( of residence)?$/,
    value: (p) => (p.contact.province ? { text: 'Canada', choice: { kind: 'text', text: 'Canada' } } : null),
  },
  // Self-identification (SECURITY §4.6 / Profile.selfId). Before the work rules: "veteran" questions
  // can mention "armed forces ... country".
  {
    key: 'eeo_gender',
    re: /\bgender\b/,
    value: (p) =>
      p.selfId.gender === 'prefer_not' || p.selfId.gender === 'self_describe'
        ? EEO_PREFER_NOT
        : { choice: { kind: 'gender', value: p.selfId.gender } },
  },
  { key: 'eeo_veteran', re: /\bveteran\b|armed forces|military service/, value: (p) => ({ choice: yesNoPreferNot(p.selfId.veteran) }) },
  { key: 'eeo_disability', re: /\bdisabilit/, value: (p) => ({ choice: yesNoPreferNot(p.selfId.disability) }) },
  { key: 'eeo_indigenous', re: /\b(indigenous|aboriginal|first nations)\b/, value: (p) => ({ choice: yesNoPreferNot(p.selfId.indigenous) }) },
  {
    key: 'eeo_visible_minority',
    re: /visible minority|racialized/,
    value: (p) => ({ choice: yesNoPreferNot(p.selfId.visibleMinority) }),
  },
  // Multi-option questions the Profile can only answer with "prefer not to say".
  {
    key: 'eeo_other',
    re: /\b(ethnicity|ethnic|race|racial|sexual orientation|neurodivergen|neurodiversity|transgender|lgbt)/,
    value: () => EEO_PREFER_NOT,
  },
  // "Eligible to work ... without sponsorship?" is a work-authorization question whose "Yes" also
  // means "no sponsorship needed". Before the sponsorship rule, which would answer it backwards.
  {
    key: 'work_authorization_no_sponsorship',
    re: /\bwithout (the )?(need (for|of) |needing |requiring |requirement (for|of) )?(any )?(visa |employer |company )?spons/,
    value: (p, label) =>
      !OTHER_COUNTRY.test(label) && AUTHORIZED.has(p.workAuthorization) && p.requiresSponsorship === false ? { choice: { kind: 'yes' } } : null,
  },
  // "sponorship": a typo seen on a real Ashby form.
  {
    key: 'sponsorship',
    re: /\bsponsor|\bsponorship/,
    value: (p, label) => (p.requiresSponsorship === null || OTHER_COUNTRY.test(label) ? null : { choice: yesNo(p.requiresSponsorship)! }),
  },
  {
    key: 'work_authorization',
    re: /\b(legally )?(authori[sz]ed|eligible|entitled|permitted) to work\b|\bwork (authori[sz]ation|eligibility)\b|right to work/,
    value: (p, label) => (AUTHORIZED.has(p.workAuthorization) && !OTHER_COUNTRY.test(label) ? { choice: { kind: 'yes' } } : null),
  },
  {
    key: 'salary',
    re: /\bsalary\b|compensation expectation|expected (pay|compensation)|desired (pay|salary|compensation)|pay expectation/,
    value: (p) => textOf(salaryText(p)),
  },
  { key: 'notice_period', re: /notice period|how much notice/, value: (p) => textOf(p.noticePeriod) },
  {
    key: 'relocation',
    re: /\brelocat/,
    value: (p) =>
      p.relocation.willing === null
        ? null
        : { text: p.relocation.willing ? 'Yes' : 'No', choice: yesNo(p.relocation.willing)! },
  },
];

/** The Profile rule key a label maps to, or null. Exposed for the selector-health check and tests. */
export function profileKeyFor(label: string): string | null {
  const n = normalizeLabel(label);
  return RULES.find((r) => r.re.test(n))?.key ?? null;
}

/** Match one field label against the Profile, then the answers (application's first, then saved). */
export function matchField(label: string, profile: Profile, answers: readonly AnswerCandidate[]): MatchOutcome {
  const n = normalizeLabel(label);
  if (n === '') return { status: 'unmatched' };
  const rule = RULES.find((r) => r.re.test(n));
  if (rule) {
    const v = rule.value(profile, n);
    if (!v) return { status: 'no_value', key: rule.key };
    return { status: 'matched', intent: { key: rule.key, source: 'profile', confidence: 1, ...v } };
  }
  // `fillable`: best candidate that may be filled; `best`: best of all (for the suggestion).
  let best: { a: AnswerCandidate; score: number } | null = null;
  let fillable: { a: AnswerCandidate; score: number } | null = null;
  for (const a of answers) {
    if (a.answer.trim() === '') continue;
    const score = labelSimilarity(label, a.question);
    if (!best || score > best.score) best = { a, score };
    if (score < ANSWER_FILL_THRESHOLD || (fillable && score <= fillable.score)) continue;
    // Exact (normalized) matches too: normalization can still merge different questions (B2-FA01).
    if (distinctTerms(label, a.question)) continue;
    fillable = { a, score };
    if (score === 1) break;
  }
  if (fillable) {
    return {
      status: 'matched',
      intent: {
        key: 'answer',
        source: 'answer',
        confidence: Math.round(fillable.score * 100) / 100,
        matchedQuestion: fillable.a.question,
        text: fillable.a.answer,
        choice: { kind: 'text', text: fillable.a.answer },
      },
    };
  }
  if (best && best.score >= ANSWER_SUGGEST_THRESHOLD) {
    return { status: 'unmatched', suggestion: { question: best.a.question, confidence: Math.round(best.score * 100) / 100 } };
  }
  return { status: 'unmatched' };
}

const PREFER_NOT_RE =
  /prefer not|decline|do not wish|dont wish|not wish to|rather not|choose not|not to (say|answer|disclose|respond|identify)|i do not want to answer|dont want to answer/;
/** A whole answer that only declines ("I prefer not to answer.", "Decline to self-identify"). */
const PREFER_NOT_ANSWER_RE =
  /^(?:i )?(?:would )?(?:prefer not|rather not|decline|do not wish|dont wish|choose not) to (?:answer|say|respond|disclose|self identify|identify|state)$|^prefer not to (?:answer|say|respond|disclose)$/;
const YES_RE = /^(yes|y|true|i am|i do|i have|i identify as|i consent)\b/;
const NOT_RE = /\b(not|dont|do not|no)\b/;
const NO_RE = /^(no|n|false|i am not|i do not|i dont|i have not|i havent)\b/;
const GENDER_RE: Record<'woman' | 'man' | 'non_binary', RegExp> = {
  woman: /^(cis(gender)? )?(woman|female)$/,
  man: /^(cis(gender)? )?(man|male)$/,
  non_binary: /^(gender )?non ?binary\b/,
};

/** Does normalized option text `o` express `intent`? */
function optionMatches(o: string, intent: ChoiceIntent): boolean {
  switch (intent.kind) {
    case 'prefer_not':
      return PREFER_NOT_RE.test(o);
    case 'yes':
      return YES_RE.test(o) && !NO_RE.test(o) && !(o !== 'yes' && /^(i am|i do|i have|i identify as)\b/.test(o) && NOT_RE.test(o));
    case 'no':
      return NO_RE.test(o) && !PREFER_NOT_RE.test(o);
    case 'gender':
      return GENDER_RE[intent.value].test(o);
    case 'text':
      return o === normalizeLabel(intent.text);
  }
}

/**
 * Index of the one option that expresses `intent`, or null (none, or ambiguous). Option texts are
 * untrusted page text. For a free-text answer, an exactly equal option wins; a "Yes…"/"No…" answer
 * maps onto a Yes/No option.
 */
export function chooseOption(options: readonly string[], intent: ChoiceIntent): number | null {
  const norm = options.map((o) => normalizeLabel(o));
  const pick = (want: ChoiceIntent) => {
    const hits = norm.flatMap((o, i) => (o !== '' && optionMatches(o, want) ? [i] : []));
    return hits.length === 1 ? hits[0]! : null;
  };
  const direct = pick(intent);
  if (direct !== null || intent.kind !== 'text') return direct;
  const t = normalizeLabel(intent.text);
  // B3-07: the Profile's "I prefer not to answer." onto the form's "Prefer not to respond / say / disclose".
  if (PREFER_NOT_ANSWER_RE.test(t)) return pick({ kind: 'prefer_not' });
  if (/^yes\b/.test(t)) return pick({ kind: 'yes' });
  if (/^no\b/.test(t)) return pick({ kind: 'no' });
  return null;
}
