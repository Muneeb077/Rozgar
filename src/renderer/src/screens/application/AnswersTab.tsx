/**
 * Screening answers tab: one row per question, in form order, with where the answer came from and a
 * control that fits the question (text, choice from the form's options, yes/no, number). Question
 * labels and options are posting text: rendered as plain text only.
 */
import { Badge, Checkbox, Icon, Select, TextArea, TextInput } from '../../ui';
import { isKnownChoice, MULTI_SEPARATOR, multiValues, type AnswerRow, type AnswersModel, type ExplainedIssue } from './model';

const SOURCE_TONE: Record<AnswerRow['source'], 'good' | 'info' | 'neutral' | 'progress' | 'teal' | 'waiting'> = {
  profile_field: 'teal',
  saved_answer: 'teal',
  prefer_not: 'neutral',
  manual: 'progress',
  ai_draft: 'info',
  ai_empty: 'progress',
  user: 'waiting',
};

function Control({ row, value, onChange, disabled }: { row: AnswerRow; value: string; onChange: (v: string) => void; disabled: boolean }) {
  const label = `Answer: ${row.label}`;
  if (row.input === 'select' || row.input === 'boolean') {
    const known = isKnownChoice(row, value);
    const options = [
      { value: '', label: 'Leave blank (answer on the form)' },
      ...(!known ? [{ value, label: `${value} (not one of the form’s options)` }] : []),
      ...[...new Set(row.options)].map((o) => ({ value: o, label: o })),
    ];
    return (
      <Select
        label={label}
        hideLabel
        value={value}
        options={options}
        onChange={onChange}
        disabled={disabled}
        error={!known ? 'This answer is not one of the form’s options. Pick one, or Rozgar leaves the field for you.' : undefined}
      />
    );
  }
  if (row.input === 'multiselect') {
    const chosen = new Set(multiValues(value, row.options));
    return (
      <fieldset className="multi" disabled={disabled}>
        <legend className="visually-hidden">{label}</legend>
        {row.options.map((o) => (
          <Checkbox
            key={o}
            label={o}
            checked={chosen.has(o)}
            onChange={(on) => {
              const next = row.options.filter((x) => (x === o ? on : chosen.has(x)));
              onChange(next.join(MULTI_SEPARATOR));
            }}
          />
        ))}
        <p className="field-hint">Rozgar leaves multi-choice boxes on the form for you to tick; your choice here is your note.</p>
      </fieldset>
    );
  }
  if (row.input === 'number' || row.input === 'text') {
    return <TextInput label={label} hideLabel value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} maxLength={10_000} inputMode={row.input === 'number' ? 'decimal' : undefined} />;
  }
  return <TextArea label={label} hideLabel value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} rows={4} maxLength={10_000} />;
}

export function AnswersTab({
  model,
  values,
  onChange,
  dropped,
  locked,
}: {
  model: AnswersModel;
  values: ReadonlyMap<number, string>;
  onChange: (id: number, value: string) => void;
  dropped: readonly ExplainedIssue[];
  locked: boolean;
}) {
  if (model.rows.length === 0 && model.files.length === 0) {
    return (
      <div className="answers-tab" data-testid="answers-tab">
        <p className="tab-intro">
          {model.matchedAtFill
            ? 'Rozgar could not read this form’s questions in advance. When it fills the form, it answers what it can from your Profile and leaves the rest for you.'
            : 'This form has no screening questions beyond your contact details, resume and cover letter.'}
        </p>
      </div>
    );
  }
  return (
    <div className="answers-tab" data-testid="answers-tab">
      <p className="tab-intro">
        Questions in the order the form asks them. Answers from your Profile never go to the AI. Edited answers are used exactly as you write
        them.
      </p>
      <ol className="answer-list">
        {model.rows.map((row) => {
          const value = values.get(row.answer.id) ?? row.answer.answer;
          const blank = value.trim() === '';
          return (
            <li key={row.answer.id} className="answer-row" data-testid={`answer-${row.answer.id}`}>
              <div className="answer-q">
                <p className="answer-label">{row.label}</p>
                <p className="answer-badges">
                  {row.required ? (
                    <Badge tone={blank ? 'danger' : 'neutral'} icon={blank ? 'alert' : 'dot'}>
                      {blank ? 'Required, still blank' : 'Required'}
                    </Badge>
                  ) : null}
                  <Badge tone={SOURCE_TONE[row.source]} icon={row.neverSentToAi ? 'user' : row.source === 'user' ? 'doc' : 'star'}>
                    {row.sourceLabel}
                  </Badge>
                  {row.neverSentToAi ? (
                    <Badge tone="neutral" icon="lock">
                      Never sent to AI
                    </Badge>
                  ) : null}
                </p>
                <p className="field-hint">{row.sourceHelp}</p>
              </div>
              <div className="answer-a">
                <Control row={row} value={value} onChange={(v) => onChange(row.answer.id, v)} disabled={locked} />
                {row.sentences && row.sentences.length > 0 && values.get(row.answer.id) === undefined ? (
                  <ul className="answer-cites" aria-label="Citations of this AI draft">
                    {row.sentences.map((s, i) => (
                      <li key={i}>
                        <span className="ledger-source-label">Cites {s.citeLabel || s.cites}:</span> {s.text}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
      {model.files.length > 0 ? (
        <div className="issue-list">
          <h3 className="sub-title">File uploads on the form</h3>
          <ul>
            {model.files.map((f, i) => (
              <li key={i}>
                <p className="issue-text">
                  {f.label}
                  {f.required ? ' (required)' : ''}
                </p>
                <p className="issue-why">Rozgar uploads only your tailored resume and cover letter. Attach anything else yourself.</p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {dropped.length > 0 ? (
        <div className="issue-list" data-testid="answers-dropped">
          <h3 className="sub-title">AI sentences Rozgar removed from the answers</h3>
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
      {model.rows.some((r) => r.source === 'ai_draft') ? (
        <p className="muted">
          <Icon name="info" size={13} /> AI drafts answer only open questions (why, describe, tell us about…) and use only your content.
        </p>
      ) : null}
    </div>
  );
}
