/**
 * Cover-letter tab: the code-written framing (read-only), the AI body with each sentence's cited
 * entry on hover / keyboard focus, the user's Profile motivation, sentences Rozgar removed and why,
 * and the body editor (saved through `applications.saveDraft`; text the user types is not re-checked).
 */
import { useId } from 'react';
import { Badge, Button, Icon, TextArea } from '../../ui';
import { OpenPdfButton } from './OpenPdfButton';
import type { ExplainedIssue, LetterModel, LetterSentence } from './model';

function Sentence({ s }: { s: LetterSentence }) {
  const id = useId();
  const note =
    s.origin === 'cited' && s.cite
      ? `Cites: ${s.cite.label}`
      : s.origin === 'yours'
        ? 'Your own words: Rozgar does not re-check text you write.'
        : s.closest
          ? `No citation is stored for this letter. Closest entry in your content: ${s.closest.label} (“${s.closest.text}”). A hint only, not a checked citation.`
          : 'No citation is stored for this letter, and no entry of your content shares enough words with this sentence. Check it carefully.';
  return (
    <>
      <span className={`sentence sentence-${s.origin}${s.origin === 'unknown' && !s.closest ? ' sentence-nomatch' : ''}`} tabIndex={0} aria-describedby={id}>
        {s.text}
        <span role="tooltip" id={id} className="sentence-tip">
          {note}
        </span>
      </span>{' '}
    </>
  );
}

function Fixed({ label, text, testId }: { label: string; text: string; testId?: string }) {
  return (
    <div className="letter-fixed" data-testid={testId}>
      <p className="letter-fixed-label">
        <Icon name="lock" size={12} /> {label}
      </p>
      <p className="letter-para">{text}</p>
    </div>
  );
}

export function LetterTab({
  model,
  dropped,
  editing,
  draft,
  onEdit,
  onDraftChange,
  letterPdf,
  locked,
  applicationId,
}: {
  model: LetterModel;
  dropped: readonly ExplainedIssue[];
  editing: boolean;
  draft: string;
  onEdit: (on: boolean) => void;
  onDraftChange: (text: string) => void;
  letterPdf: boolean;
  /** Submitted (or busy): no editing. */
  locked: boolean;
  applicationId: number;
}) {
  const hasCites = model.body.some((p) => p.some((s) => s.origin !== 'unknown'));
  return (
    <div className="letter-tab" data-testid="letter-tab">
      <p className="tab-intro">
        {model.structured
          ? 'Rozgar writes the greeting, opening and closing itself. The AI wrote only the body, and every body sentence had to cite an entry of your content and pass the check. '
          : 'This letter does not have Rozgar’s usual layout (it was edited as a whole), so all of it is shown as one text. '}
        {hasCites
          ? 'Hover or focus a sentence to see the entry it cites.'
          : 'No citations are stored for this letter: you edited it, or it was prepared before Rozgar kept them. Hover or focus a sentence to see the closest entry in your content, as a hint.'}
      </p>
      {model.empty && !editing ? (
        <p className="ledger-warn" data-testid="letter-empty">
          <Icon name="alert" size={14} /> There is no cover letter: no AI sentence passed the check. Rozgar fills the form without one. You can write a body
          yourself.
        </p>
      ) : null}
      {letterPdf ? (
        <div className="pdf-actions">
          <span className="muted">A cover-letter PDF passed the ATS check and is uploaded where the form asks for a file.</span>
          <OpenPdfButton applicationId={applicationId} kind="cover_letter_pdf" />
        </div>
      ) : !model.empty ? (
        <p className="muted">No cover-letter PDF for this version: Rozgar pastes the text where the form has a cover-letter box.</p>
      ) : null}

      <article className="letter-sheet" aria-label="Cover letter">
        {model.salutation ? <Fixed label="Written by Rozgar" text={model.salutation} testId="letter-salutation" /> : null}
        {model.opening ? <Fixed label="Written by Rozgar from the posting" text={model.opening} /> : null}

        {editing ? (
          <div className="letter-editor">
            <TextArea
              label={model.structured ? 'Letter body (the AI part)' : 'Cover letter'}
              hint="Separate paragraphs with a blank line. Rozgar uses your words as you write them and does not re-check them: make sure every claim is true."
              value={draft}
              onChange={(e) => onDraftChange(e.target.value)}
              rows={12}
              maxLength={18_000}
              data-testid="letter-editor"
            />
          </div>
        ) : (
          <div className="letter-body" data-testid="letter-body">
            {model.body.map((p, i) => (
              <p key={i} className="letter-para">
                {p.map((s, j) => (
                  <Sentence key={j} s={s} />
                ))}
              </p>
            ))}
          </div>
        )}

        {model.motivation ? <Fixed label="Your motivation, from your Profile (never sent to AI)" text={model.motivation} /> : null}
        {model.closing ? <Fixed label="Written by Rozgar" text={model.closing} /> : null}
        {model.signOff ? <Fixed label="Written by Rozgar" text={model.signOff} /> : null}
      </article>

      {!locked ? (
        <div className="letter-actions">
          {editing ? (
            <Button size="sm" onClick={() => onEdit(false)}>
              Close the editor
            </Button>
          ) : (
            <Button size="sm" icon="doc" onClick={() => onEdit(true)} data-testid="edit-letter">
              {model.structured ? 'Edit the body' : 'Edit the letter'}
            </Button>
          )}
          <span className="muted">Saving an edit makes a new version and clears your approval.</span>
        </div>
      ) : null}

      {dropped.length > 0 ? (
        <div className="issue-list" data-testid="letter-dropped">
          <h3 className="sub-title">
            AI sentences Rozgar removed from the letter{' '}
            <Badge tone="neutral">{dropped.length}</Badge>
          </h3>
          <ul>
            {dropped.map((e, i) => (
              <li key={i}>
                <p className="issue-text">
                  <del>{e.issue.text}</del>
                </p>
                <p className="issue-why">
                  {e.reason} {e.outcome}
                </p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
