/**
 * Which Profile fields the cloud redactor masks (SECURITY §4.5, B1-RB2-04). M2's
 * `getRedactionRules` should return `buildRedactionRules(currentProfile)`.
 *
 * Passed: first / last / full name, email, phone (any spelling, see `createPiiRedactor`), the salary
 * range (every common spelling), the work-authorization status as the phrase a person would write
 * (`permanent resident`, `open work permit`, ...), and a self-described gender the user typed.
 *
 * Deliberately **not** passed:
 * - `contact.city` / `province`: they are not secret and appear in every job posting
 *   (`Toronto-based`); masking them would break tailoring. The Profile has no street address.
 * - raw enum words (`other`, `man`, `woman`, `yes`, `no`, `prefer_not`, `citizen`): they are common
 *   words and would mask job text everywhere. Sponsorship and the yes/no self-ID answers have no
 *   distinctive spelling, so they are not text values at all (screening answers never go to the AI).
 * - links, notice period, relocation, saved answers.
 */
import type { Profile } from '../../shared/contracts/application';
import type { RedactionRules } from './redact';

/** Work-authorization statuses as people write them; `citizen` / `other` / `prefer_not` have none. */
const WORK_AUTH_PHRASES: Partial<Record<Profile['workAuthorization'], readonly string[]>> = {
  permanent_resident: ['permanent resident'],
  open_work_permit: ['open work permit'],
  employer_work_permit: ['employer-specific work permit', 'employer work permit'],
  study_permit: ['study permit'],
};

export function buildRedactionRules(profile: Profile): RedactionRules {
  const { firstName, lastName, email, phone } = profile.contact;
  const first = firstName.trim();
  const last = lastName.trim();
  const values = [first, last, first && last ? `${first} ${last}` : '', email.trim(), phone.trim()];
  values.push(...(WORK_AUTH_PHRASES[profile.workAuthorization] ?? []));
  const selfDescribed = profile.selfId.gender === 'self_describe' ? (profile.selfId.genderSelfDescribe ?? '').trim() : '';
  // Short free text ("m", "nb") would mask ordinary words; only distinctive answers are passed.
  if (selfDescribed.length >= 4) values.push(selfDescribed);
  return {
    sensitiveValues: [...new Set(values.filter((v) => v.length >= 2))],
    salary: profile.salary ? { min: profile.salary.min, max: profile.salary.max } : null,
  };
}
