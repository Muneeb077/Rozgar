/**
 * Approval state (M3-0b gate, M3-2 UI). Main is the authority: `fill` of a form or a Gmail draft is
 * refused unless `approvedRevision === revision`, and every prepare / saveDraft makes a new revision
 * with the approval cleared. This model only decides what the screen shows and enables:
 *
 *   not_prepared ──prepare──▶ unapproved ──approve(rev)──▶ approved
 *                               ▲   │                          │
 *                               │   └──edit (unsaved)──▶ editing (approve disabled until saved)
 *                               └──────save / re-prepare (new revision, approval cleared)──┘
 *
 * `cleared` marks an unapproved draft whose previous revision the user had approved: the screen says
 * "Your edit cleared the approval" instead of the first-time wording.
 */
import type { Application, ApplicationStatus } from '../../../../../shared/contracts';

export type ApprovalKind = 'not_prepared' | 'unapproved' | 'cleared' | 'approved' | 'submitted';

export interface ApprovalState {
  kind: ApprovalKind;
  revision: number;
}

/** The tracker statuses (`TRACKER_STATUSES`; a type-only copy: the renderer imports no contract values). */
const SUBMITTED_STATUSES = {
  Applied: true,
  Interview: true,
  Rejected: true,
  Offer: true,
  Withdrawn: true,
  'No response': true,
  queued: false,
  prepared: false,
  filled: false,
} as const satisfies Record<ApplicationStatus, boolean>;

export function isSubmitted(app: Pick<Application, 'status'>): boolean {
  return SUBMITTED_STATUSES[app.status];
}

export function isApproved(app: Pick<Application, 'revision' | 'approvedRevision'>): boolean {
  return app.approvedRevision !== null && app.approvedRevision === app.revision;
}

/**
 * The state of `app`. `previous` is the application as the screen last saw it: when that revision was
 * approved and this one is a newer, unapproved revision, the approval was cleared by a change.
 */
export function approvalOf(app: Application, previous?: Pick<Application, 'revision' | 'approvedRevision'> | null): ApprovalState {
  const revision = app.revision;
  if (isSubmitted(app)) return { kind: 'submitted', revision };
  if (app.status === 'queued' || revision === 0) return { kind: 'not_prepared', revision };
  if (isApproved(app)) return { kind: 'approved', revision };
  const wasApproved =
    (previous && previous.revision < revision && isApproved(previous)) || (app.approvedRevision !== null && app.approvedRevision < revision);
  return { kind: wasApproved ? 'cleared' : 'unapproved', revision };
}

export interface ApprovalInputs {
  state: ApprovalState;
  /** Unsaved edits in the screen (letter, answers). */
  dirty: boolean;
  /** A prepare / save / approve / fill call is running. */
  busy: boolean;
  /** Labels of required questions that are still blank. */
  blankRequired: readonly string[];
  /** The user ticked "I will answer these on the form myself". */
  blanksAcknowledged: boolean;
  /** The resume PDF was not built or failed the ATS check: nothing can be uploaded. */
  resumeUnusable: boolean;
}

export interface ApprovalView {
  canApprove: boolean;
  /** Why the approve button is disabled (null when enabled or already approved). */
  disabledReason: string | null;
  /** Headline for the approval panel. */
  headline: string;
  /** Warnings the user should read before approving (plain text). */
  warnings: string[];
  /** The blank-required acknowledgement checkbox is needed. */
  needsBlankAck: boolean;
  /** Labels of the blank required questions (shown in a collapsible list under the count). */
  blankRequired: readonly string[];
}

export function approvalView(i: ApprovalInputs): ApprovalView {
  const warnings: string[] = [];
  // B3-A10: a count only; the questions are in a collapsible list (and marked in the Answers tab), so
  // a long form does not push the approve button out of view.
  if (i.blankRequired.length > 0) {
    warnings.push(
      `${i.blankRequired.length} required question${i.blankRequired.length === 1 ? ' is' : 's are'} still blank. Rozgar leaves blank answers for you on the form.`,
    );
  }
  if (i.resumeUnusable) warnings.push('The resume PDF was not built or failed the ATS check, so Rozgar has no resume to upload. Prepare again before you fill.');
  const needsBlankAck = i.blankRequired.length > 0 && i.state.kind !== 'approved';

  const headline: Record<ApprovalKind, string> = {
    not_prepared: 'Prepare this application to review it.',
    unapproved: `Not approved yet (version ${i.state.revision}). Rozgar fills nothing until you approve.`,
    cleared: `Approval cleared: version ${i.state.revision} changed after you approved. Review it and approve again.`,
    approved: `Approved (version ${i.state.revision}). Any change clears this approval.`,
    submitted: 'Submitted. This application can no longer change.',
  };

  let disabledReason: string | null = null;
  if (i.state.kind === 'approved') disabledReason = null;
  else if (i.state.kind === 'not_prepared') disabledReason = 'Prepare this application first.';
  else if (i.state.kind === 'submitted') disabledReason = 'This application was already submitted.';
  else if (i.busy) disabledReason = 'Wait until Rozgar is done.';
  else if (i.dirty) disabledReason = 'Save or discard your changes first: you approve the saved version.';
  else if (needsBlankAck && !i.blanksAcknowledged) disabledReason = 'Confirm that you will answer the blank required questions yourself.';

  const canApprove = (i.state.kind === 'unapproved' || i.state.kind === 'cleared') && disabledReason === null;
  return { canApprove, disabledReason: i.state.kind === 'approved' ? null : disabledReason, headline: headline[i.state.kind], warnings, needsBlankAck, blankRequired: i.blankRequired };
}
