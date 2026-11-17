/**
 * Per-ATS knowledge: where the form is, which fields must exist (selector health), where the
 * resume/cover letter go, and what the confirmation page looks like. Built from the recorded public
 * markup in `tests/fixtures/ats/` (2026-11-12).
 */
import type { FillableAts } from './hosts';
import type { ScanConfig } from './scan';

/** A structural anchor the form must have; `label` is checked against the scanned label. */
export interface HealthAnchor {
  name: string;
  selector: string;
  label?: RegExp;
}

export interface ConfirmationRules {
  /** Path patterns of the ATS's own confirmation page (same host as the form). */
  paths: readonly RegExp[];
  /** Elements only the confirmation state has. */
  selectors: readonly string[];
  /** Confirmation wording; only trusted once the form itself is gone. */
  texts: readonly RegExp[];
}

export interface AtsAdapter {
  id: FillableAts;
  scan: ScanConfig;
  /** Required anchors; when any is missing or mislabelled nothing is filled. */
  health: readonly HealthAnchor[];
  resumeInput: string;
  coverLetter: {
    /** File input for a cover-letter PDF. */
    file: string | null;
    /** Button that reveals the text box ("Enter manually"), if the box is not always shown. */
    reveal: string | null;
    /** Text box for a pasted cover letter. */
    textarea: string | null;
  };
  /** Field refs handled by the adapter's own file/cover-letter logic, skipped by the generic matcher. */
  reservedSelectors: readonly string[];
  confirmation: ConfirmationRules;
}

const greenhouse: AtsAdapter = {
  id: 'greenhouse',
  scan: {
    root: '#application-form',
    ignore: '.iti__country-container, .iti__dropdown-content, #resume_text, [name="g-recaptcha-response"]',
    question: null,
    yesNo: null,
  },
  health: [
    { name: 'form', selector: 'form#application-form' },
    { name: 'first name', selector: '#application-form input#first_name', label: /first name/i },
    { name: 'last name', selector: '#application-form input#last_name', label: /last name/i },
    { name: 'email', selector: '#application-form input#email', label: /e-?mail/i },
    { name: 'resume upload', selector: '#application-form input[type="file"]#resume', label: /resume|cv/i },
    { name: 'submit button', selector: '#application-form button[type="submit"]' },
  ],
  resumeInput: '#application-form input[type="file"]#resume',
  coverLetter: {
    file: '#application-form input[type="file"]#cover_letter',
    reveal: '#application-form button[data-testid="cover_letter-text"]',
    textarea: '#application-form textarea#cover_letter_text',
  },
  reservedSelectors: ['#resume', '#cover_letter', '#cover_letter_text'],
  confirmation: {
    paths: [/^\/[^/]+\/jobs\/\d+\/confirmation\/?$/],
    selectors: ['.confirmation .confirmation__content'],
    texts: [/thank you for applying/i, /application (has been |was )?(successfully )?(submitted|received)/i],
  },
};

const lever: AtsAdapter = {
  id: 'lever',
  scan: {
    root: 'form#application-form',
    ignore: '#customPronounsTextField, .dropdown-container, #hcaptchaResponseInput, .awli-application-row',
    question: { container: 'li.application-question', label: '.application-label' },
    yesNo: null,
  },
  health: [
    { name: 'form', selector: 'form#application-form' },
    { name: 'resume upload', selector: 'form#application-form input[type="file"][name="resume"]' },
    { name: 'full name', selector: 'form#application-form input[name="name"]', label: /name/i },
    { name: 'email', selector: 'form#application-form input[name="email"]', label: /e-?mail/i },
    { name: 'submit button', selector: 'form#application-form #btn-submit' },
  ],
  resumeInput: 'form#application-form input[type="file"][name="resume"]',
  coverLetter: { file: null, reveal: null, textarea: 'form#application-form textarea[name="comments"]' },
  reservedSelectors: ['input[name="resume"]', 'textarea[name="comments"]'],
  confirmation: {
    paths: [/^\/[^/]+\/[0-9a-f-]{36}\/thanks\/?$/i],
    selectors: ['[data-qa="msg-submit-success"]'],
    texts: [/application submitted/i, /thank(s| you) for applying/i],
  },
};

const ashby: AtsAdapter = {
  id: 'ashby',
  scan: {
    root: '.ashby-application-form-container',
    ignore: '.ashby-application-form-autofill-pane',
    question: { container: '.ashby-application-form-field-entry, fieldset', label: '.ashby-application-form-question-title' },
    yesNo: '.ashby-application-form-input-yesno',
  },
  health: [
    { name: 'form', selector: '.ashby-application-form-container' },
    { name: 'name', selector: 'input#_systemfield_name', label: /name/i },
    { name: 'email', selector: 'input#_systemfield_email', label: /e-?mail/i },
    { name: 'resume upload', selector: 'input[type="file"]#_systemfield_resume', label: /resume|cv/i },
    { name: 'submit button', selector: '.ashby-application-form-submit-button' },
  ],
  resumeInput: 'input[type="file"]#_systemfield_resume',
  coverLetter: { file: null, reveal: null, textarea: null },
  reservedSelectors: ['#_systemfield_resume'],
  confirmation: {
    paths: [],
    selectors: ['.ashby-application-form-success-container'],
    texts: [/application (was |has been )?(successfully )?submitted/i, /thank(s| you) for applying/i],
  },
};

export const ADAPTERS: Readonly<Record<FillableAts, AtsAdapter>> = Object.freeze({ greenhouse, lever, ashby });
