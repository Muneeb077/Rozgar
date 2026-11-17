/**
 * Fill engine: scan → health check → fill each field from the Profile / answers → upload the
 * resume (and cover letter) → stop. It never clicks Submit (see `guard.ts`); every click goes
 * through `safeClick`, keys other than typing are never pressed except Escape (closes a menu).
 */
import type { Locator, Page } from 'playwright-core';
import type { Profile } from '../../shared/contracts';
import type { AtsAdapter } from './adapters';
import { armSubmitBlocker, safeClick, SubmitGuardError } from './guard';
import { checkFormHealth, type HealthReport } from './health';
import { chooseOption, matchField, PROVINCE_NAMES, type AnswerCandidate, type ChoiceIntent, type FieldIntent } from './matcher';
import { refSelector, scanForm, type ScannedField } from './scan';
import { normalizeLabel } from './text';

export interface FillInput {
  profile: Profile;
  /** This application's screening answers first, then the Profile's saved answers. */
  answers: readonly AnswerCandidate[];
  /** Validated path of the generated, ATS-checked resume PDF for this application. */
  resumePath: string;
  /** Validated cover-letter PDF, when one was generated. */
  coverLetterPath: string | null;
  coverLetterText: string | null;
  /**
   * Called once, right after the first write into the page (a typed/picked field, a pasted letter,
   * an attached file), before anything else can throw (B2-F09): from then on the fill counts as
   * automated activity even if a later step fails.
   */
  onFirstWrite?: () => unknown;
}

export type FieldStatus = 'filled' | 'kept' | 'blank';

export interface FieldReport {
  label: string;
  required: boolean;
  status: FieldStatus;
  source?: 'profile' | 'answer' | 'file';
  confidence?: number;
  matchedQuestion?: string;
  /** Why a field stayed blank. */
  reason?: string;
  suggestion?: { question: string; confidence: number };
}

export interface FillReport {
  ats: AtsAdapter['id'];
  health: HealthReport;
  fields: FieldReport[];
  resumeUploaded: boolean;
  coverLetter: 'file' | 'text' | 'none';
  /** Submit attempts the in-page blocker cancelled while filling. Must be 0. */
  blockedSubmitAttempts: number;
}

export interface FillTimings {
  /** Wait for the form root to appear. */
  formTimeoutMs: number;
  /** Wait for a combobox's options. */
  optionsTimeoutMs: number;
}

export const DEFAULT_FILL_TIMINGS: FillTimings = { formTimeoutMs: 20_000, optionsTimeoutMs: 4_000 };

const ESC = (s: string) => s.replace(/["\\]/g, '\\$&');

/** Reserved selectors are compound (no combinators), so appending the ref selector narrows them. */
async function isReserved(page: Page, adapter: AtsAdapter, f: ScannedField): Promise<boolean> {
  for (const sel of adapter.reservedSelectors) {
    if ((await page.locator(`${sel}${refSelector(f.ref)}`).count()) > 0) return true;
  }
  return false;
}

/** Visible options of an open combobox: its `aria-controls` listbox, else react-select's id. */
function comboboxOptions(page: Page, f: ScannedField, controls: string | null): Locator {
  const ids = [controls, f.id ? `react-select-${f.id}-listbox` : null].filter((x): x is string => !!x);
  if (ids.length === 0) return page.locator('[role="listbox"]:visible [role="option"]');
  return page.locator(ids.map((id) => `[id="${ESC(id)}"] [role="option"]`).join(', '));
}

function locationMatch(options: readonly string[], profile: Profile): number | null {
  const city = normalizeLabel(profile.contact.city);
  if (!city) return null;
  const code = profile.contact.province?.toLowerCase() ?? null;
  const name = profile.contact.province ? normalizeLabel(PROVINCE_NAMES[profile.contact.province]) : null;
  const hits = options.flatMap((raw, i) => {
    const o = normalizeLabel(raw);
    if (o !== city && !o.startsWith(`${city} `)) return [];
    if (code === null || name === null) return [i];
    const rest = ` ${o.slice(city.length)} `;
    return rest.includes(` ${name} `) || rest.includes(` ${code} `) ? [i] : [];
  });
  return hits.length >= 1 ? hits[0]! : null;
}

async function fillCombobox(page: Page, f: ScannedField, intent: FieldIntent, profile: Profile, t: FillTimings): Promise<string | null> {
  const input = page.locator(refSelector(f.ref));
  await safeClick(input, 'open');
  const search =
    intent.key === 'location' ? profile.contact.city : intent.key === 'country' ? (intent.text ?? '') : '';
  if (search) await input.fill(search);
  const opts = comboboxOptions(page, f, await input.getAttribute('aria-controls'));
  try {
    await opts.first().waitFor({ state: 'visible', timeout: t.optionsTimeoutMs });
  } catch {
    await input.fill('');
    await input.press('Escape');
    return 'no options appeared';
  }
  const texts = (await opts.allInnerTexts()).map((s) => s.trim());
  const choice: ChoiceIntent | undefined = intent.choice ?? (intent.text !== undefined ? { kind: 'text', text: intent.text } : undefined);
  const idx = intent.key === 'location' ? locationMatch(texts, profile) : choice ? chooseOption(texts, choice) : null;
  if (idx === null) {
    if (search) await input.fill('');
    await input.press('Escape');
    return 'no option matched';
  }
  await safeClick(opts.nth(idx), 'choice');
  return null;
}

async function fillChoice(page: Page, f: ScannedField, intent: FieldIntent): Promise<string | null> {
  const choice: ChoiceIntent | undefined = intent.choice ?? (intent.text !== undefined ? { kind: 'text', text: intent.text } : undefined);
  if (!choice) return 'no value';
  const idx = chooseOption(f.options, choice);
  if (idx === null) return 'no option matched';
  if (f.kind === 'select') {
    await page.locator(refSelector(f.ref)).selectOption({ index: idx });
    return null;
  }
  await safeClick(page.locator(refSelector(f.ref, idx)), 'choice');
  return null;
}

async function fillOne(page: Page, f: ScannedField, intent: FieldIntent, input: FillInput, t: FillTimings): Promise<string | null> {
  switch (f.kind) {
    case 'text':
    case 'textarea': {
      const text = intent.text ?? (intent.choice?.kind === 'text' ? intent.choice.text : undefined);
      if (text === undefined) return 'no text value';
      await page.locator(refSelector(f.ref)).fill(text);
      return null;
    }
    case 'combobox':
      return fillCombobox(page, f, intent, input.profile, t);
    case 'select':
    case 'radio':
    case 'yesno':
      return fillChoice(page, f, intent);
    case 'checkbox':
      // Multi-select groups: only "prefer not to say" can be derived from the Profile. Single
      // checkboxes are consents/acknowledgements: always the user's call.
      if (!f.multiple || intent.choice?.kind !== 'prefer_not') return 'left for you';
      return fillChoice(page, f, intent);
    case 'file':
      return 'only the generated resume/cover letter is ever uploaded';
  }
}

async function uploadFiles(page: Page, adapter: AtsAdapter, input: FillInput, report: FillReport, wrote: () => Promise<void>): Promise<void> {
  const resume = page.locator(adapter.resumeInput);
  try {
    await resume.setInputFiles(input.resumePath);
  } finally {
    // A failed upload may still have attached the file.
    await wrote();
  }
  report.resumeUploaded = true;
  report.fields.push({ label: 'Resume', required: true, status: 'filled', source: 'file' });

  const cl = adapter.coverLetter;
  if (report.coverLetter !== 'none') {
    // Already pasted into a box labelled "Cover letter".
  } else if (input.coverLetterPath && cl.file && (await page.locator(cl.file).count()) === 1) {
    await page.locator(cl.file).setInputFiles(input.coverLetterPath);
    await wrote();
    report.coverLetter = 'file';
  } else if (input.coverLetterText && cl.textarea) {
    if (cl.reveal && (await page.locator(cl.textarea).count()) === 0 && (await page.locator(cl.reveal).count()) === 1) {
      await safeClick(page.locator(cl.reveal), 'reveal');
      await page.locator(cl.textarea).waitFor({ state: 'attached', timeout: 3_000 }).catch(() => undefined);
    }
    const box = page.locator(cl.textarea);
    if ((await box.count()) === 1 && (await box.inputValue()).trim() === '') {
      await box.fill(input.coverLetterText);
      await wrote();
      report.coverLetter = 'text';
    }
  }
  if (report.coverLetter !== 'none' && !report.fields.some((f) => f.label === 'Cover letter' || /^cover letter/i.test(f.label)))
    report.fields.push({ label: 'Cover letter', required: false, status: 'filled', source: 'file' });
}

/**
 * Fills the ATS form on `page`. On a failed health check nothing is touched. The in-page submit
 * blocker is armed for the whole fill.
 */
export async function fillApplicationForm(
  page: Page,
  adapter: AtsAdapter,
  input: FillInput,
  timings: FillTimings = DEFAULT_FILL_TIMINGS,
): Promise<FillReport> {
  await page.locator(adapter.scan.root).first().waitFor({ state: 'attached', timeout: timings.formTimeoutMs }).catch(() => undefined);
  const fields = await scanForm(page, adapter.scan);
  const health = await checkFormHealth(page, adapter, fields);
  const report: FillReport = { ats: adapter.id, health, fields: [], resumeUploaded: false, coverLetter: 'none', blockedSubmitAttempts: 0 };
  if (!health.ok) return report;

  let written = false;
  const wrote = async (): Promise<void> => {
    if (written) return;
    written = true;
    await input.onFirstWrite?.();
  };
  const disarm = await armSubmitBlocker(page);
  try {
    for (const f of fields) {
      if (await isReserved(page, adapter, f)) continue;
      const base = { label: f.label || '(unlabelled field)', required: f.required };
      if (f.hasValue) {
        report.fields.push({ ...base, status: 'kept', reason: 'already filled' });
        continue;
      }
      const isCoverLetter = /^cover letter\b/.test(normalizeLabel(f.label));
      if (isCoverLetter && f.kind === 'file' && input.coverLetterPath) {
        try {
          await page.locator(refSelector(f.ref)).setInputFiles(input.coverLetterPath);
        } finally {
          await wrote();
        }
        report.coverLetter = 'file';
        report.fields.push({ ...base, status: 'filled', source: 'file' });
        continue;
      }
      if (isCoverLetter && f.kind === 'textarea' && input.coverLetterText) {
        try {
          await page.locator(refSelector(f.ref)).fill(input.coverLetterText);
        } finally {
          await wrote();
        }
        report.coverLetter = 'text';
        report.fields.push({ ...base, status: 'filled', source: 'file' });
        continue;
      }
      const m = matchField(f.label, input.profile, input.answers);
      if (m.status !== 'matched') {
        report.fields.push({
          ...base,
          status: 'blank',
          reason: m.status === 'no_value' ? 'not in your Profile' : 'no matching answer',
          ...(m.status === 'unmatched' && m.suggestion ? { suggestion: m.suggestion } : {}),
        });
        continue;
      }
      let reason: string | null;
      let threw = false;
      try {
        reason = await fillOne(page, f, m.intent, input, timings);
      } catch (e) {
        threw = true;
        reason = e instanceof SubmitGuardError ? e.message : 'could not be filled';
      }
      // A field that threw may have been typed into partway, so it counts too.
      if (reason === null || threw) await wrote();
      const meta = {
        source: m.intent.source,
        confidence: m.intent.confidence,
        ...(m.intent.matchedQuestion ? { matchedQuestion: m.intent.matchedQuestion } : {}),
      };
      report.fields.push(reason === null ? { ...base, status: 'filled', ...meta } : { ...base, status: 'blank', reason, ...meta });
    }
    await uploadFiles(page, adapter, input, report, wrote);
  } finally {
    report.blockedSubmitAttempts = Math.max(0, await disarm());
  }
  return report;
}

/** Short, user-facing summary for `FillResult.detail` (≤ 2000 chars). */
export function summarizeReport(r: FillReport): string {
  if (!r.health.ok) {
    return clip(`This ${r.ats} form looks different from what Rozgar knows (${r.health.problems.join('; ')}). Nothing was filled; the page is open for you.`);
  }
  const filled = r.fields.filter((f) => f.status === 'filled').length;
  const blank = r.fields.filter((f) => f.status === 'blank');
  const low = r.fields.filter((f) => f.status === 'filled' && f.source === 'answer' && (f.confidence ?? 1) < 1);
  const parts = [`Filled ${filled} field${filled === 1 ? '' : 's'}${r.resumeUploaded ? ', resume attached' : ''}. Review the form, then click Submit yourself.`];
  if (blank.length > 0) {
    parts.push(`Left blank for you: ${blank.map((f) => `${f.label}${f.required ? ' (required)' : ''}`).join('; ')}.`);
  }
  if (low.length > 0) parts.push(`Check these matched answers: ${low.map((f) => `${f.label} (${Math.round((f.confidence ?? 0) * 100)}%)`).join('; ')}.`);
  if (r.blockedSubmitAttempts > 0) parts.push(`Warning: ${r.blockedSubmitAttempts} automatic submit attempt(s) were blocked.`);
  return clip(parts.join(' '));
}

function clip(s: string): string {
  return s.length > 2000 ? `${s.slice(0, 1999)}…` : s;
}
