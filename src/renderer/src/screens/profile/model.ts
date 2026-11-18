/**
 * Profile form model (pure): the editable draft (strings for inputs), conversion to and from the
 * contract `Profile`, the `profile.set` patch of changed top-level fields, and validation mirroring
 * `ProfileSchema` (types only: the renderer never imports zod).
 */
import type { Profile, ProfilePatch, Province, SelfId, YesNoPreferNot } from '../../../../shared/contracts';

export type WorkAuthorization = Profile['workAuthorization'];
export type Gender = SelfId['gender'];
export type TriState = 'unset' | 'yes' | 'no';

export const WORK_AUTH_LABELS: Record<WorkAuthorization, string> = {
  citizen: 'Canadian citizen',
  permanent_resident: 'Permanent resident',
  open_work_permit: 'Open work permit',
  employer_work_permit: 'Employer-specific work permit',
  study_permit: 'Study permit',
  other: 'Other',
  prefer_not: 'Prefer not to say',
};

export const GENDER_LABELS: Record<Gender, string> = {
  woman: 'Woman',
  man: 'Man',
  non_binary: 'Non-binary',
  self_describe: 'I describe myself (below)',
  prefer_not: 'Prefer not to say',
};

export const YES_NO_PREFER_LABELS: Record<YesNoPreferNot, string> = {
  yes: 'Yes',
  no: 'No',
  prefer_not: 'Prefer not to say',
};

export const TRI_LABELS: Record<TriState, string> = {
  unset: 'Not answered (I fill it in myself)',
  yes: 'Yes',
  no: 'No',
};

/** Limits from `ProfileSchema`. */
export const LIMITS = {
  name: 100,
  email: 320,
  phone: 40,
  city: 100,
  url: 2048,
  otherLinks: 10,
  noticePeriod: 100,
  salary: 10_000_000,
  locations: 50,
  location: 100,
  genderSelfDescribe: 100,
  savedAnswers: 200,
  question: 2000,
  answer: 10_000,
  letterMotivation: 1500,
} as const;

export interface SavedAnswerDraft {
  /** Local key for React lists. */
  key: number;
  question: string;
  answer: string;
}

export interface ProfileDraft {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  city: string;
  province: Province | '';
  linkedin: string;
  github: string;
  portfolio: string;
  otherLinks: string[];
  workAuthorization: WorkAuthorization;
  requiresSponsorship: TriState;
  noticePeriod: string;
  salaryOn: boolean;
  salaryMin: string;
  salaryMax: string;
  salaryPeriod: 'year' | 'hour';
  relocationWilling: TriState;
  /** One place per line. */
  relocationLocations: string;
  gender: Gender;
  genderSelfDescribe: string;
  indigenous: YesNoPreferNot;
  visibleMinority: YesNoPreferNot;
  disability: YesNoPreferNot;
  veteran: YesNoPreferNot;
  savedAnswers: SavedAnswerDraft[];
  letterMotivation: string;
}

const tri = (v: boolean | null): TriState => (v === null ? 'unset' : v ? 'yes' : 'no');
const fromTri = (v: TriState): boolean | null => (v === 'unset' ? null : v === 'yes');

let answerKey = 0;
export const nextAnswerKey = () => ++answerKey;

export function toDraft(p: Profile): ProfileDraft {
  return {
    firstName: p.contact.firstName,
    lastName: p.contact.lastName,
    email: p.contact.email,
    phone: p.contact.phone,
    city: p.contact.city,
    province: p.contact.province ?? '',
    linkedin: p.links.linkedin ?? '',
    github: p.links.github ?? '',
    portfolio: p.links.portfolio ?? '',
    otherLinks: [...p.links.other],
    workAuthorization: p.workAuthorization,
    requiresSponsorship: tri(p.requiresSponsorship),
    noticePeriod: p.noticePeriod,
    salaryOn: p.salary !== null,
    salaryMin: p.salary ? String(p.salary.min) : '',
    salaryMax: p.salary ? String(p.salary.max) : '',
    salaryPeriod: p.salary?.period ?? 'year',
    relocationWilling: tri(p.relocation.willing),
    relocationLocations: p.relocation.locations.join('\n'),
    gender: p.selfId.gender,
    genderSelfDescribe: p.selfId.genderSelfDescribe ?? '',
    indigenous: p.selfId.indigenous,
    visibleMinority: p.selfId.visibleMinority,
    disability: p.selfId.disability,
    veteran: p.selfId.veteran,
    savedAnswers: p.savedAnswers.map((a) => ({ key: nextAnswerKey(), question: a.question, answer: a.answer })),
    letterMotivation: p.letterMotivation,
  };
}

/** Comparable form of a draft (list keys left out). */
export function draftSignature(d: ProfileDraft): string {
  return JSON.stringify({ ...d, savedAnswers: d.savedAnswers.map((a) => [a.question, a.answer]) });
}

const url = (v: string) => (v.trim() === '' ? null : v.trim());
const lines = (v: string) =>
  v
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');

/** The draft as a `Profile` (assumes `validate(draft)` passed). */
export function fromDraft(d: ProfileDraft): Profile {
  const salaryOn = d.salaryOn && (d.salaryMin.trim() !== '' || d.salaryMax.trim() !== '');
  return {
    contact: {
      firstName: d.firstName.trim(),
      lastName: d.lastName.trim(),
      email: d.email.trim(),
      phone: d.phone.trim(),
      city: d.city.trim(),
      province: d.province === '' ? null : d.province,
    },
    workAuthorization: d.workAuthorization,
    requiresSponsorship: fromTri(d.requiresSponsorship),
    salary: salaryOn
      ? { min: Number(d.salaryMin.trim() || d.salaryMax.trim()), max: Number(d.salaryMax.trim() || d.salaryMin.trim()), currency: 'CAD', period: d.salaryPeriod }
      : null,
    noticePeriod: d.noticePeriod.trim(),
    relocation: { willing: fromTri(d.relocationWilling), locations: lines(d.relocationLocations) },
    links: {
      linkedin: url(d.linkedin),
      github: url(d.github),
      portfolio: url(d.portfolio),
      other: d.otherLinks.map((l) => l.trim()).filter((l) => l !== ''),
    },
    selfId: {
      gender: d.gender,
      genderSelfDescribe: d.gender === 'self_describe' && d.genderSelfDescribe.trim() !== '' ? d.genderSelfDescribe.trim() : null,
      indigenous: d.indigenous,
      visibleMinority: d.visibleMinority,
      disability: d.disability,
      veteran: d.veteran,
    },
    savedAnswers: d.savedAnswers.map((a) => ({ question: a.question.trim(), answer: a.answer })),
    letterMotivation: d.letterMotivation.trim(),
  };
}

/** `profile.set` input: only the top-level fields that differ from the saved profile. */
export function patchFor(saved: Profile, next: Profile): ProfilePatch {
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(next) as (keyof Profile)[]) {
    if (JSON.stringify(next[key]) !== JSON.stringify(saved[key])) patch[key] = next[key];
  }
  return patch;
}

/** Field keys used by errors: draft keys, `otherLinks.<i>`, `savedAnswers.<i>.question|answer`. */
export type ErrorMap = Record<string, string>;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function urlError(v: string): string | null {
  const s = v.trim();
  if (s === '') return null;
  if (s.length > LIMITS.url) return 'The address is too long.';
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:') return 'The address must start with https://';
  } catch {
    return 'Enter a full address, starting with https://';
  }
  return null;
}

const tooLong = (label: string, max: number) => `${label} can be at most ${max.toLocaleString('en-CA')} characters.`;

function salaryError(v: string, other: string): string | null {
  const s = v.trim();
  if (s === '') return other.trim() === '' ? 'Enter at least a minimum or a maximum.' : null;
  if (!/^\d+$/.test(s)) return 'Use whole dollars, digits only.';
  if (Number(s) > LIMITS.salary) return 'That is more than 10,000,000.';
  return null;
}

/** Field errors of the draft (empty map = valid). */
export function validate(d: ProfileDraft): ErrorMap {
  const e: ErrorMap = {};
  const max = (key: keyof ProfileDraft, label: string, n: number) => {
    const v = d[key];
    if (typeof v === 'string' && v.trim().length > n) e[key] = tooLong(label, n);
  };
  max('firstName', 'First name', LIMITS.name);
  max('lastName', 'Last name', LIMITS.name);
  max('phone', 'Phone', LIMITS.phone);
  max('city', 'City', LIMITS.city);
  max('noticePeriod', 'Notice period', LIMITS.noticePeriod);
  max('genderSelfDescribe', 'Your description', LIMITS.genderSelfDescribe);
  if (d.email.trim() !== '' && (!EMAIL_RE.test(d.email.trim()) || d.email.trim().length > LIMITS.email)) e['email'] = 'Enter an email address like name@example.com.';
  for (const k of ['linkedin', 'github', 'portfolio'] as const) {
    const err = urlError(d[k]);
    if (err) e[k] = err;
  }
  d.otherLinks.forEach((l, i) => {
    const err = urlError(l);
    if (err) e[`otherLinks.${i}`] = err;
  });
  if (d.otherLinks.filter((l) => l.trim() !== '').length > LIMITS.otherLinks) e['otherLinks'] = `Up to ${LIMITS.otherLinks} other links.`;
  if (d.salaryOn) {
    const minErr = salaryError(d.salaryMin, d.salaryMax);
    const maxErr = salaryError(d.salaryMax, d.salaryMin);
    if (minErr) e['salaryMin'] = minErr;
    if (maxErr && !(minErr && d.salaryMax.trim() === '')) e['salaryMax'] = maxErr;
    if (!minErr && !maxErr && d.salaryMin.trim() !== '' && d.salaryMax.trim() !== '' && Number(d.salaryMax) < Number(d.salaryMin))
      e['salaryMax'] = 'The maximum must be at least the minimum.';
  }
  const locs = lines(d.relocationLocations);
  if (locs.length > LIMITS.locations) e['relocationLocations'] = `Up to ${LIMITS.locations} places, one per line.`;
  else if (locs.some((l) => l.length > LIMITS.location)) e['relocationLocations'] = `Each place can be at most ${LIMITS.location} characters.`;
  if (d.savedAnswers.length > LIMITS.savedAnswers) e['savedAnswers'] = `Up to ${LIMITS.savedAnswers} saved answers.`;
  d.savedAnswers.forEach((a, i) => {
    if (a.question.trim() === '') e[`savedAnswers.${i}.question`] = 'Write the question this answer is for.';
    else if (a.question.trim().length > LIMITS.question) e[`savedAnswers.${i}.question`] = tooLong('The question', LIMITS.question);
    if (a.answer.length > LIMITS.answer) e[`savedAnswers.${i}.answer`] = tooLong('The answer', LIMITS.answer);
  });
  if (d.letterMotivation.trim().length > LIMITS.letterMotivation) e['letterMotivation'] = tooLong('Your motivation', LIMITS.letterMotivation);
  return e;
}

/** Maps an IPC issue path (`contact.email`, `links.other.2`, `savedAnswers.0.question`) to a form key. */
export function issueKey(path: string): string {
  const map: Record<string, string> = {
    'contact.firstName': 'firstName',
    'contact.lastName': 'lastName',
    'contact.email': 'email',
    'contact.phone': 'phone',
    'contact.city': 'city',
    'contact.province': 'province',
    'links.linkedin': 'linkedin',
    'links.github': 'github',
    'links.portfolio': 'portfolio',
    'salary.min': 'salaryMin',
    'salary.max': 'salaryMax',
    salary: 'salaryMax',
    'relocation.locations': 'relocationLocations',
    'selfId.genderSelfDescribe': 'genderSelfDescribe',
  };
  if (map[path]) return map[path];
  const other = /^links\.other\.(\d+)$/.exec(path);
  if (other) return `otherLinks.${other[1]}`;
  if (/^relocation\.locations\.\d+$/.test(path)) return 'relocationLocations';
  return path;
}
