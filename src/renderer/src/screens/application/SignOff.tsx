/**
 * The sign-off rail: unsaved changes, the approval for the current version, then what Rozgar may do
 * with it (fill / Gmail draft / open the posting), the result, and "Did you submit?".
 */
import type { Application, FillResult } from '../../../../shared/contracts';
import { Badge, Button, Checkbox, Icon, formatDateTime } from '../../ui';
import { CHANNEL_HELP, parseFillDetail, type ActionId, type ActionView, type ApprovalState, type ApprovalView } from './model';

const STATE_LOOK: Record<ApprovalState['kind'], { tone: 'good' | 'progress' | 'danger' | 'neutral'; icon: 'check' | 'clock' | 'alert' | 'ring' | 'plane'; word: string }> = {
  approved: { tone: 'good', icon: 'check', word: 'Approved' },
  unapproved: { tone: 'progress', icon: 'clock', word: 'Not approved' },
  cleared: { tone: 'danger', icon: 'alert', word: 'Approval cleared' },
  not_prepared: { tone: 'neutral', icon: 'ring', word: 'Not prepared' },
  submitted: { tone: 'good', icon: 'plane', word: 'Submitted' },
};

const PENDING_REASON: Record<'page_closed' | 'timeout' | 'left_ats', string> = {
  page_closed: 'The form tab was closed before Rozgar saw a confirmation page.',
  timeout: 'Rozgar stopped watching the form before a confirmation page appeared.',
  left_ats: 'You left the application site before a confirmation page appeared.',
};

export interface SignOffProps {
  application: Application;
  state: ApprovalState;
  view: ApprovalView;
  ack: boolean;
  onAck: (v: boolean) => void;
  onApprove: () => void;
  approving: boolean;
  dirty: boolean;
  saving: boolean;
  onSave: () => void;
  onDiscard: () => void;
  actions: readonly ActionView[];
  onAction: (id: ActionId) => void;
  running: ActionId | null;
  result: FillResult | null;
  pending: { reason: 'page_closed' | 'timeout' | 'left_ats'; at: string } | null;
  onConfirmSubmitted: (yes: boolean) => void;
  confirming: boolean;
  /** Opens the Answers tab, where blank required questions are marked (B3-A10). */
  onShowAnswers?: () => void;
}

export function SignOff(p: SignOffProps) {
  const look = STATE_LOOK[p.state.kind];
  const summary = p.result ? parseFillDetail(p.result.detail) : null;
  return (
    <aside className="signoff" aria-label="Approve and apply" data-testid="signoff">
      {p.dirty ? (
        <section className="signoff-block signoff-dirty" aria-labelledby="dirty-title" data-testid="unsaved">
          <h3 className="signoff-title" id="dirty-title">
            <Icon name="doc" size={15} /> Unsaved changes
          </h3>
          <p className="signoff-text">Saving makes a new version. You then approve that version.</p>
          <div className="signoff-buttons">
            <Button variant="primary" onClick={p.onSave} busy={p.saving} data-testid="save-draft">
              Save changes
            </Button>
            <Button variant="ghost" onClick={p.onDiscard} disabled={p.saving}>
              Discard
            </Button>
          </div>
        </section>
      ) : null}

      <section className={`signoff-block signoff-approval approval-${p.state.kind}`} aria-labelledby="approval-title" data-testid="approval">
        <div className="stamp" aria-hidden="true">
          <span className="stamp-label">Version</span>
          <span className="stamp-number">{p.state.revision}</span>
        </div>
        <h3 className="signoff-title" id="approval-title">
          <Badge tone={look.tone} icon={look.icon}>
            {look.word}
          </Badge>
        </h3>
        <p className="signoff-text" data-testid="approval-headline" aria-live="polite">
          {p.view.headline}
        </p>
        {p.view.warnings.map((w) => (
          <p key={w} className="signoff-warn">
            <Icon name="alert" size={14} /> {w}
          </p>
        ))}
        {p.view.blankRequired.length > 0 ? (
          <div className="signoff-blanks" data-testid="blank-required">
            <details>
              <summary>Show {p.view.blankRequired.length === 1 ? 'the blank question' : `the ${p.view.blankRequired.length} blank questions`}</summary>
              <ul className="result-list">
                {p.view.blankRequired.map((label, i) => (
                  <li key={i}>{label}</li>
                ))}
              </ul>
            </details>
            {p.onShowAnswers ? (
              <button type="button" className="link-btn" onClick={p.onShowAnswers} data-testid="blank-to-answers">
                Answer them in the Answers tab
              </button>
            ) : null}
          </div>
        ) : null}
        {p.view.needsBlankAck ? (
          <Checkbox label="I will answer the blank required questions on the form myself." checked={p.ack} onChange={p.onAck} data-testid="blank-ack" />
        ) : null}
        {p.state.kind === 'unapproved' || p.state.kind === 'cleared' ? (
          // B3-A10: stays in view at the bottom of the rail when the block is taller than the window.
          <div className="approve-bar">
            <Button
              variant="primary"
              icon="check"
              onClick={p.onApprove}
              disabled={!p.view.canApprove}
              busy={p.approving}
              aria-describedby={p.view.disabledReason ? 'approve-why' : undefined}
              data-testid="approve"
            >
              I reviewed this: approve version {p.state.revision}
            </Button>
            {p.view.disabledReason ? (
              <p className="field-hint" id="approve-why">
                {p.view.disabledReason}
              </p>
            ) : (
              <p className="field-hint">You approve the resume, the cover letter and the answers as shown. Any later change clears it.</p>
            )}
          </div>
        ) : null}
      </section>

      <section className="signoff-block" aria-labelledby="act-title" data-testid="actions">
        <h3 className="signoff-title" id="act-title">
          Apply
        </h3>
        <p className="signoff-text">{CHANNEL_HELP[p.application.channel]}</p>
        {p.actions.map((a) => (
          <div key={a.id} className={`action ${a.primary ? 'action-primary' : ''}`}>
            <Button
              variant={a.primary ? 'primary' : 'secondary'}
              icon={a.id === 'fill' ? 'play' : a.id === 'gmail_draft' ? 'plane' : a.id === 'open_posting' ? 'external' : 'check'}
              disabled={!a.enabled || (p.running !== null && p.running !== a.id)}
              busy={p.running === a.id}
              onClick={() => p.onAction(a.id)}
              aria-describedby={`action-note-${a.id}`}
              data-testid={`action-${a.id}`}
            >
              {a.label}
            </Button>
            <p className="field-hint" id={`action-note-${a.id}`}>
              {a.disabledReason ? <strong className="action-why">{a.disabledReason} </strong> : null}
              {a.note}
            </p>
          </div>
        ))}
      </section>

      {p.result && summary ? (
        <section className="signoff-block" aria-labelledby="result-title" data-testid="fill-result" aria-live="polite">
          <h3 className="signoff-title" id="result-title">
            {p.result.outcome === 'browser_filled' ? 'Form filled, not submitted' : p.result.outcome === 'gmail_draft_created' ? 'Gmail draft created, not sent' : 'Opened for you'}
          </h3>
          {summary.closedWarning ? (
            <p className="signoff-warn">
              <Icon name="alert" size={14} /> {summary.closedWarning}
            </p>
          ) : null}
          <p className="signoff-text">{summary.summary}</p>
          {summary.healthProblems.length > 0 ? (
            <>
              <p className="signoff-warn">The form did not look the way Rozgar expects, so nothing was filled:</p>
              <ul className="result-list">
                {summary.healthProblems.map((h, i) => (
                  <li key={i}>{h}</li>
                ))}
              </ul>
            </>
          ) : null}
          {summary.leftBlank.length > 0 ? (
            <>
              <p className="signoff-text">Left blank for you:</p>
              <ul className="result-list" data-testid="left-blank">
                {summary.leftBlank.map((f, i) => (
                  <li key={i}>
                    {f.label}
                    {f.required ? <strong> (required)</strong> : null}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {summary.toCheck.length > 0 ? (
            <>
              <p className="signoff-text">Check these matched answers:</p>
              <ul className="result-list">
                {summary.toCheck.map((f, i) => (
                  <li key={i}>{f}</li>
                ))}
              </ul>
            </>
          ) : null}
          {summary.blockedSubmits > 0 ? (
            <p className="signoff-warn">
              <Icon name="alert" size={14} /> The page tried to submit itself {summary.blockedSubmits} time(s); Rozgar blocked it.
            </p>
          ) : null}
        </section>
      ) : null}

      {p.pending ? (
        <section className="signoff-block signoff-confirm" aria-labelledby="submitq-title" data-testid="did-you-submit">
          <h3 className="signoff-title" id="submitq-title">
            <Icon name="question" size={15} /> Did you submit?
          </h3>
          <p className="signoff-text">
            {PENDING_REASON[p.pending.reason]} ({formatDateTime(p.pending.at)})
          </p>
          <div className="signoff-buttons">
            <Button variant="primary" icon="check" onClick={() => p.onConfirmSubmitted(true)} busy={p.confirming}>
              Yes, I submitted it
            </Button>
            <Button onClick={() => p.onConfirmSubmitted(false)} disabled={p.confirming}>
              No, not submitted
            </Button>
          </div>
        </section>
      ) : null}
    </aside>
  );
}
