/**
 * What the user can do with an application, per channel (SYSTEM_DESIGN §3.3, M3-2 "Act"):
 * - `ats_form`: Fill the form in the Rozgar browser (needs approval). Rozgar never clicks Submit.
 * - `email`: Create a Gmail draft (needs approval). Rozgar never sends it.
 * - `prepare_only`: Open the posting in the user's browser (no approval needed: nothing is automated).
 * Then "I submitted it" (mark Applied) once the user has submitted.
 *
 * Fill and Gmail draft both call `applications.fill`; main picks by channel and re-checks the gate.
 */
import type { Application, Channel } from '../../../../../shared/contracts';
import { approvalOf, isApproved, isSubmitted } from './approval';

export type ActionId = 'fill' | 'gmail_draft' | 'open_posting' | 'mark_applied';

export interface ActionView {
  id: ActionId;
  label: string;
  enabled: boolean;
  /** Why it is disabled (null when enabled). */
  disabledReason: string | null;
  /** Always-visible note under the button (human in the loop). */
  note: string;
  primary: boolean;
}

/** What each channel means for the user (longer than `ui` `CHANNEL_LABELS`). */
export const CHANNEL_HELP: Record<Channel, string> = {
  ats_form: 'Application form (Rozgar fills it, you submit)',
  email: 'Email (Rozgar creates a Gmail draft, you send it)',
  prepare_only: 'Apply on the website yourself (Rozgar opens the link)',
};

export interface ActionInputs {
  application: Application;
  dirty: boolean;
  busy: boolean;
}

export function actionsFor({ application: app, dirty, busy }: ActionInputs): ActionView[] {
  const state = approvalOf(app);
  const submitted = isSubmitted(app);
  const prepared = state.kind !== 'not_prepared';
  const gate = (): string | null => {
    if (submitted) return 'This application was already submitted.';
    if (!prepared) return 'Prepare this application first.';
    if (busy) return 'Wait until Rozgar is done.';
    if (dirty) return 'Save your changes and approve them first.';
    if (!isApproved(app)) return state.kind === 'cleared' ? 'Your change cleared the approval: approve this version first.' : 'Approve this application first.';
    return null;
  };
  const out: ActionView[] = [];
  if (app.channel === 'ats_form') {
    const reason = gate();
    out.push({
      id: 'fill',
      label: app.status === 'filled' ? 'Fill the form again' : 'Fill the application form',
      enabled: reason === null,
      disabledReason: reason,
      note: 'Rozgar opens the form in its own browser window and fills it. It never clicks Submit: you check the form and submit it yourself.',
      primary: true,
    });
  } else if (app.channel === 'email') {
    const reason = gate();
    out.push({
      id: 'gmail_draft',
      label: 'Create Gmail draft',
      enabled: reason === null,
      disabledReason: reason,
      note: 'Rozgar creates a draft in your Gmail with the letter and your resume attached. It never sends it: you review and send it from Gmail.',
      primary: true,
    });
  } else {
    const reason = submitted ? 'This application was already submitted.' : !prepared ? 'Prepare this application first.' : busy ? 'Wait until Rozgar is done.' : null;
    out.push({
      id: 'open_posting',
      label: 'Open the posting',
      enabled: reason === null,
      disabledReason: reason,
      note: 'Rozgar cannot fill this site. It opens the posting in your browser; your tailored files stay ready in Rozgar.',
      primary: true,
    });
  }
  const markReason = submitted ? 'Already marked as applied.' : !prepared ? 'Prepare this application first.' : busy ? 'Wait until Rozgar is done.' : null;
  out.push({
    id: 'mark_applied',
    label: 'I submitted it: mark as applied',
    enabled: markReason === null,
    disabledReason: markReason,
    note: 'Only after you clicked Submit (or sent the email) yourself. Adds the row to Tracker.xlsx.',
    primary: false,
  });
  return out;
}

export interface FillSummary {
  /** "This posting may be closed: …" (B2-04), shown as a warning; the fill still ran. */
  closedWarning: string | null;
  /** The first sentence(s) of the detail. */
  summary: string;
  /** Fields left blank for the user, with "(required)" kept in `required`. */
  leftBlank: { label: string; required: boolean }[];
  /** Answers matched with < 100 % confidence. */
  toCheck: string[];
  /** The form did not look like the known form: nothing was filled. */
  healthProblems: string[];
  /** Automatic submit attempts the in-page guard blocked. */
  blockedSubmits: number;
}

const CLOSED_PREFIX = 'This posting may be closed: its job board no longer lists it.';

/** Splits `FillResult.detail` (apply/fill.ts `summarizeReport`) into its parts for display. */
export function parseFillDetail(detail: string | null): FillSummary {
  let rest = (detail ?? '').trim();
  let closedWarning: string | null = null;
  if (rest.startsWith('This posting may be closed:')) {
    closedWarning = rest.startsWith(CLOSED_PREFIX) ? CLOSED_PREFIX : rest.split(/(?<=\.)\s/)[0]!;
    rest = rest.slice(closedWarning.length).trim();
  }
  const out: FillSummary = { closedWarning, summary: rest, leftBlank: [], toCheck: [], healthProblems: [], blockedSubmits: 0 };
  const health = /looks different from what Rozgar knows \((.*)\)\. Nothing was filled/.exec(rest);
  if (health) out.healthProblems = health[1]!.split('; ').filter(Boolean);
  const blank = /Left blank for you: (.*?)\.(?= Check these| Warning:|$)/.exec(rest);
  if (blank) {
    out.leftBlank = blank[1]!.split('; ').filter(Boolean).map((l) => {
      const required = l.endsWith(' (required)');
      return { label: required ? l.slice(0, -' (required)'.length) : l, required };
    });
  }
  const check = /Check these matched answers: (.*?)\.(?= Warning:|$)/.exec(rest);
  if (check) out.toCheck = check[1]!.split('; ').filter(Boolean);
  const blocked = /Warning: (\d+) automatic submit attempt/.exec(rest);
  if (blocked) out.blockedSubmits = Number(blocked[1]);
  const cut = rest.search(/ Left blank for you:| Check these matched answers:| Warning: \d+ automatic/);
  out.summary = cut === -1 ? rest : rest.slice(0, cut);
  return out;
}
