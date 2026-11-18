/** Small building blocks shared by the settings sections. */
import { useId, useState, type ReactNode } from 'react';
import { Button, ErrorState, Field, Icon, type UiError } from '../../ui';

/** A titled group inside a section (h3 + optional one-line explanation). */
export function Group({ title, description, children, actions, testId }: { title: ReactNode; description?: ReactNode; children: ReactNode; actions?: ReactNode; testId?: string }) {
  const id = useId();
  return (
    <section className="settings-group" aria-labelledby={id} data-testid={testId}>
      <header className="settings-group-head">
        <div>
          <h3 className="settings-group-title" id={id}>
            {title}
          </h3>
          {description ? <p className="settings-group-desc">{description}</p> : null}
        </div>
        {actions ? <div className="settings-group-actions">{actions}</div> : null}
      </header>
      {children}
    </section>
  );
}

/** Save / discard for a draft section. Always rendered so its place in the tab order is stable. */
export function SaveBar({ dirty, busy, error, onSave, onDiscard, invalid }: { dirty: boolean; busy: boolean; error: UiError | null; onSave: () => void; onDiscard: () => void; invalid?: boolean }) {
  return (
    <div className="settings-savebar" data-testid="save-bar">
      {error ? <ErrorState error={error} title="Not saved" /> : null}
      <div className="settings-savebar-row">
        <p className="settings-savebar-state" role="status">
          {invalid ? (
            <>
              <Icon name="alert" size={14} /> Fix the highlighted values to save.
            </>
          ) : dirty ? (
            'You have changes that are not saved.'
          ) : (
            'All changes are saved.'
          )}
        </p>
        <Button onClick={onDiscard} disabled={!dirty || busy}>
          Discard changes
        </Button>
        <Button variant="primary" icon="check" onClick={onSave} disabled={!dirty || invalid} busy={busy}>
          Save changes
        </Button>
      </div>
    </div>
  );
}

/**
 * A whole-number field. Keeps what the user types; reports a number only when it is a whole number
 * in range, and `onValidity(false)` otherwise (so the section can block saving).
 */
export function NumberField({ label, hint, value, min, max, unit, onChange, onValidity, className }: { label: string; hint?: ReactNode; value: number; min: number; max: number; unit?: string; onChange: (n: number) => void; onValidity: (valid: boolean) => void; className?: string }) {
  const [text, setText] = useState(String(value));
  const [seen, setSeen] = useState(value);
  // A discard or a save from outside resets the text (derived state, no effect).
  if (seen !== value && Number(text) !== value) {
    setSeen(value);
    setText(String(value));
  }
  const n = Number(text);
  const valid = text.trim() !== '' && Number.isInteger(n) && n >= min && n <= max;
  return (
    <Field label={label} hint={hint} error={valid ? undefined : `Enter a whole number from ${min} to ${max}.`} className={className}>
      {(p) => (
        <span className="settings-number">
          <input
            {...p}
            className="input"
            type="number"
            inputMode="numeric"
            min={min}
            max={max}
            step={1}
            value={text}
            onChange={(e) => {
              const t = e.target.value;
              setText(t);
              const v = Number(t);
              const ok = t.trim() !== '' && Number.isInteger(v) && v >= min && v <= max;
              onValidity(ok);
              if (ok) {
                setSeen(v);
                onChange(v);
              }
            }}
          />
          {unit ? <span className="settings-unit">{unit}</span> : null}
        </span>
      )}
    </Field>
  );
}
