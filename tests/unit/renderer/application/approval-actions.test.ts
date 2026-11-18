import { describe, expect, it } from 'vitest';
import { formatIpcErrorMessage } from '../../../../src/shared/contracts';
import {
  actionsFor,
  approvalOf,
  approvalView,
  explainError,
  formatElapsed,
  groupIssues,
  PREPARE_RUN_ORDER,
  stepIndex,
  parseFillDetail,
  type ApprovalInputs,
} from '../../../../src/renderer/src/screens/application/model';
import { application } from './fixtures';

const inputs = (over: Partial<ApprovalInputs> = {}): ApprovalInputs => ({
  state: { kind: 'unapproved', revision: 1 },
  dirty: false,
  busy: false,
  blankRequired: [],
  blanksAcknowledged: false,
  resumeUnusable: false,
  ...over,
});

describe('approvalOf', () => {
  it('follows the gate: unapproved → approved → cleared after an edit', () => {
    const v1 = application({ revision: 1, approvedRevision: null });
    expect(approvalOf(v1).kind).toBe('unapproved');
    const ok = application({ revision: 1, approvedRevision: 1 });
    expect(approvalOf(ok).kind).toBe('approved');
    const v2 = application({ revision: 2, approvedRevision: null });
    expect(approvalOf(v2, ok).kind).toBe('cleared');
    expect(approvalOf(v2, v1).kind).toBe('unapproved');
    expect(approvalOf(application({ revision: 0, status: 'queued' })).kind).toBe('not_prepared');
    expect(approvalOf(application({ status: 'Applied', approvedRevision: 1 })).kind).toBe('submitted');
  });
});

describe('approvalView', () => {
  it('enables approve only for a saved, unapproved, idle draft', () => {
    expect(approvalView(inputs()).canApprove).toBe(true);
    const dirty = approvalView(inputs({ dirty: true }));
    expect(dirty.canApprove).toBe(false);
    expect(dirty.disabledReason).toMatch(/Save or discard/);
    expect(approvalView(inputs({ busy: true })).canApprove).toBe(false);
    const approved = approvalView(inputs({ state: { kind: 'approved', revision: 1 } }));
    expect(approved).toMatchObject({ canApprove: false, disabledReason: null });
    expect(approved.headline).toMatch(/^Approved/);
    expect(approvalView(inputs({ state: { kind: 'cleared', revision: 2 } })).headline).toMatch(/^Approval cleared/);
  });

  it('requires acknowledging blank required questions', () => {
    const v = approvalView(inputs({ blankRequired: ['How did you hear about us?'] }));
    expect(v).toMatchObject({ canApprove: false, needsBlankAck: true });
    // B3-A10: a count in the warning; the labels go to the collapsible list.
    expect(v.warnings[0]).toMatch(/^1 required question is still blank\./);
    expect(v.blankRequired).toEqual(['How did you hear about us?']);
    const many = approvalView(inputs({ blankRequired: Array.from({ length: 9 }, (_, i) => `A long required question number ${i + 1}?`) }));
    expect(many.warnings[0]).toMatch(/^9 required questions are still blank\./);
    expect(many.warnings.join(' ')).not.toContain('question number 1?');
    expect(approvalView(inputs({ blankRequired: ['x'], blanksAcknowledged: true })).canApprove).toBe(true);
  });

  it('warns when no resume PDF can be uploaded', () => {
    expect(approvalView(inputs({ resumeUnusable: true })).warnings[0]).toMatch(/no resume to upload/);
  });
});

describe('actionsFor', () => {
  it('gates Fill behind approval and says Rozgar never submits', () => {
    const [fill, mark] = actionsFor({ application: application(), dirty: false, busy: false });
    expect(fill).toMatchObject({ id: 'fill', enabled: false, disabledReason: 'Approve this application first.' });
    expect(fill!.note).toMatch(/never clicks Submit/);
    expect(mark).toMatchObject({ id: 'mark_applied', enabled: true });
    const [ok] = actionsFor({ application: application({ approvedRevision: 1 }), dirty: false, busy: false });
    expect(ok!.enabled).toBe(true);
    const [dirty] = actionsFor({ application: application({ approvedRevision: 1 }), dirty: true, busy: false });
    expect(dirty!.enabled).toBe(false);
  });

  it('email: Gmail draft gated; prepare-only: Open posting not gated', () => {
    const [draft] = actionsFor({ application: application({ channel: 'email' }), dirty: false, busy: false });
    expect(draft).toMatchObject({ id: 'gmail_draft', enabled: false });
    expect(draft!.note).toMatch(/never sends/);
    const [open] = actionsFor({ application: application({ channel: 'prepare_only' }), dirty: false, busy: false });
    expect(open).toMatchObject({ id: 'open_posting', enabled: true });
  });

  it('disables everything once submitted', () => {
    const acts = actionsFor({ application: application({ status: 'Applied', approvedRevision: 1 }), dirty: false, busy: false });
    expect(acts.every((a) => !a.enabled)).toBe(true);
  });
});

describe('parseFillDetail', () => {
  it('splits the fill summary into blank fields, checks and warnings', () => {
    const d = parseFillDetail(
      'This posting may be closed: its job board no longer lists it. Filled 9 fields, resume attached. Review the form, then click Submit yourself. Left blank for you: Salary expectations (required); Pronouns. Check these matched answers: How did you hear (80%). Warning: 1 automatic submit attempt(s) were blocked.',
    );
    expect(d.closedWarning).toBe('This posting may be closed: its job board no longer lists it.');
    expect(d.summary).toBe('Filled 9 fields, resume attached. Review the form, then click Submit yourself.');
    expect(d.leftBlank).toEqual([
      { label: 'Salary expectations', required: true },
      { label: 'Pronouns', required: false },
    ]);
    expect(d.toCheck).toEqual(['How did you hear (80%)']);
    expect(d.blockedSubmits).toBe(1);
  });

  it('reads selector-health problems', () => {
    const d = parseFillDetail('This greenhouse form looks different from what Rozgar knows (missing #email; no submit button). Nothing was filled; the page is open for you.');
    expect(d.healthProblems).toEqual(['missing #email', 'no submit button']);
    expect(parseFillDetail(null).summary).toBe('');
  });
});

describe('explainError', () => {
  const failed = (message: string) => new Error(`Error invoking remote method: ${formatIpcErrorMessage({ code: 'FAILED', message })}`);
  it('maps the gate refusals and busy states', () => {
    expect(explainError(failed('Review and approve this application first. Rozgar fills forms…'))).toMatchObject({ title: 'Not approved yet', next: 'approve' });
    expect(explainError(failed('This application changed after you approved it. Review…')).next).toBe('approve');
    expect(explainError(failed('This application changed since you opened it. Review…')).next).toBe('reload');
    expect(explainError(failed('Prepare this application first.')).next).toBe('prepare');
    expect(explainError(failed('This application was already submitted.')).next).toBe('none');
    expect(explainError(failed('This application is being prepared. Try again when it is done.')).next).toBe('wait');
    expect(explainError(failed('Something odd.'))).toMatchObject({ title: 'That did not work', message: 'Something odd.', next: 'retry' });
    expect(explainError(new Error(formatIpcErrorMessage({ code: 'INVALID_OUTPUT', message: 'x' }))).message).toMatch(/inside Rozgar/);
  });
});

describe('groupIssues', () => {
  it('separates resume issues from removed AI sentences', () => {
    const g = groupIssues([
      { kind: 'unsupported_number', sourceItemId: 'b1', text: 'x', detail: '20%', resolution: 'reverted_to_original' },
      { kind: 'unsupported_skill', sourceItemId: null, text: 'Kubernetes', detail: 'Kubernetes', resolution: 'dropped' },
      { kind: 'unknown_source', sourceItemId: null, text: 'exp-x', detail: 'entry exp-x is not a experience entry of the content pool', resolution: 'dropped' },
      { kind: 'unsupported_claim', sourceItemId: 'b2', text: 'I already work at the firm.', detail: 'relationship claim', resolution: 'dropped', area: 'letter' },
      { kind: 'unsupported_number', sourceItemId: null, text: 'I led 40 engineers.', detail: '40', resolution: 'dropped', area: 'answers' },
    ]);
    expect(g.revertedBySource.get('b1')).toHaveLength(1);
    expect(g.resumeSkills).toHaveLength(1);
    expect(g.resumeEntries).toHaveLength(1);
    expect(g.prose.map((p) => [p.where, p.outcome])).toEqual([
      ['letter', 'Rozgar removed this sentence from the cover letter.'],
      ['answers', 'Rozgar removed this sentence from a screening answer.'],
    ]);
  });
});

describe('prepare steps', () => {
  it('lists the steps in main\'s run order, not the enum order', () => {
    expect(PREPARE_RUN_ORDER.map((s) => s.id)).toEqual(['questions', 'score', 'tailor', 'ground', 'render', 'letter', 'answers', 'ats']);
    expect(stepIndex('ats')).toBe(7);
    expect(stepIndex('questions')).toBe(0);
    expect(stepIndex(null)).toBe(-1);
  });
});

describe('formatElapsed', () => {
  it('formats seconds and minutes', () => {
    expect(formatElapsed(12_400)).toBe('12 s');
    expect(formatElapsed(65_000)).toBe('1 min 05 s');
  });
});
