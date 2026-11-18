/** Display components: badges, cards, empty / error / loading states, the match-score meter. */
import type { ReactNode } from 'react';
import type { ApplicationStatus } from '../../../shared/contracts';
import { Icon, type IconName } from './Icon';
import { STATUS_LABELS } from './labels';
import type { UiError } from './ipc';

export type Tone = 'info' | 'progress' | 'waiting' | 'good' | 'teal' | 'neutral' | 'danger';

/** A short label with a tone and an icon. Tones never carry meaning alone: the text does. */
export function Badge({ tone = 'neutral', icon, children, title }: { tone?: Tone; icon?: IconName; children: ReactNode; title?: string }) {
  return (
    <span className={`badge tone-${tone}`} title={title}>
      {icon ? <Icon name={icon} size={12} /> : null}
      {children}
    </span>
  );
}

const STATUS_LOOK: Record<ApplicationStatus, { tone: Tone; icon: IconName }> = {
  queued: { tone: 'neutral', icon: 'ring' },
  prepared: { tone: 'progress', icon: 'half' },
  filled: { tone: 'waiting', icon: 'clock' },
  Applied: { tone: 'good', icon: 'plane' },
  Interview: { tone: 'teal', icon: 'star' },
  Offer: { tone: 'good', icon: 'check' },
  Rejected: { tone: 'neutral', icon: 'x' },
  Withdrawn: { tone: 'neutral', icon: 'minus' },
  'No response': { tone: 'neutral', icon: 'minus' },
};

export function statusTone(status: ApplicationStatus): Tone {
  return STATUS_LOOK[status].tone;
}

/** An application status: icon + word + tone. */
export function StatusBadge({ status }: { status: ApplicationStatus }) {
  const look = STATUS_LOOK[status];
  return (
    <Badge tone={look.tone} icon={look.icon}>
      {STATUS_LABELS[status]}
    </Badge>
  );
}

/** A skill or keyword chip. `kind` adds an icon and a screen-reader word. */
export function Chip({ kind, children }: { kind?: 'matched' | 'missing'; children: ReactNode }) {
  return (
    <span className={`chip${kind ? ` chip-${kind}` : ''}`}>
      {kind === 'matched' ? <Icon name="check" size={12} /> : kind === 'missing' ? <Icon name="minus" size={12} /> : null}
      {kind ? <span className="visually-hidden">{kind === 'matched' ? 'In your resume: ' : 'Not in your resume: '}</span> : null}
      {children}
    </span>
  );
}

export interface CardProps {
  title?: ReactNode;
  /** Heading level of the title (default 3). */
  level?: 2 | 3 | 4;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Renders as `<section aria-labelledby>` when a title is given. */
  id?: string;
}

export function Card({ title, level = 3, actions, children, className, id }: CardProps) {
  const H = `h${level}` as const;
  const titleId = id ? `${id}-title` : undefined;
  return (
    <section className={['card', className ?? ''].filter(Boolean).join(' ')} aria-labelledby={title ? titleId : undefined} id={id}>
      {title || actions ? (
        <header className="card-head">
          {title ? (
            <H className="card-title" id={titleId}>
              {title}
            </H>
          ) : (
            <span />
          )}
          {actions ? <div className="card-actions">{actions}</div> : null}
        </header>
      ) : null}
      {children}
    </section>
  );
}

/** `label: null` = purely visual (the caller announces the busy state, e.g. `aria-busy`). */
export function Spinner({ size = 18, label = 'Loading' }: { size?: number; label?: string | null }) {
  return (
    <span className="spinner" role={label ? 'status' : undefined} style={{ width: size, height: size }}>
      {label ? <span className="visually-hidden">{label}</span> : null}
    </span>
  );
}

export function EmptyState({ title, children, action, icon = 'info' }: { title: ReactNode; children?: ReactNode; action?: ReactNode; icon?: IconName }) {
  return (
    <div className="empty">
      <Icon name={icon} size={22} className="empty-icon" />
      <p className="empty-title">{title}</p>
      {children ? <div className="empty-body">{children}</div> : null}
      {action ? <div className="empty-action">{action}</div> : null}
    </div>
  );
}

/** An inline error with an optional retry. Announced politely (`role="alert"` only for blocking errors). */
export function ErrorState({ error, onRetry, title = 'This did not load' }: { error: UiError; onRetry?: () => void; title?: ReactNode }) {
  return (
    <div className="error-state" role="alert">
      <Icon name="alert" size={18} />
      <div>
        <p className="error-title">{title}</p>
        <p className="error-body">{error.message}</p>
        {error.issues.length > 0 ? (
          <ul className="error-issues">
            {error.issues.map((i) => (
              <li key={`${i.path}:${i.message}`}>
                {i.path ? `${i.path}: ` : ''}
                {i.message}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {onRetry ? (
        <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>
          <Icon name="refresh" size={14} />
          <span>Try again</span>
        </button>
      ) : null}
    </div>
  );
}

export type ScoreBand = 'strong' | 'fair' | 'weak';
export function scoreBand(score: number): ScoreBand {
  return score >= 75 ? 'strong' : score >= 50 ? 'fair' : 'weak';
}
const BAND_WORDS: Record<ScoreBand, string> = { strong: 'Strong match', fair: 'Fair match', weak: 'Weak match' };

/**
 * The match score as a ten-segment ruler with the number beside it. `compact` (tables) shows the
 * number and a short ruler; the band word is always available to screen readers.
 */
export function ScoreMeter({ score, compact = false }: { score: number | null; compact?: boolean }) {
  if (score === null) {
    return (
      <span className={`score score-none${compact ? ' score-compact' : ''}`}>
        <span className="score-num" aria-hidden="true">
          {'–'}
        </span>
        <span className="visually-hidden">Not scored yet</span>
      </span>
    );
  }
  const band = scoreBand(score);
  const lit = Math.round(score / 10);
  return (
    <span
      className={`score score-${band}${compact ? ' score-compact' : ''}`}
      role="meter"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={score}
      aria-valuetext={`${score} out of 100, ${BAND_WORDS[band].toLowerCase()}`}
      aria-label="Match score"
    >
      <span className="score-num">{score}</span>
      <span className="score-ruler" aria-hidden="true">
        {Array.from({ length: 10 }, (_, i) => (
          <span key={i} className={i < lit ? 'tick tick-on' : 'tick'} />
        ))}
      </span>
      {compact ? null : <span className="score-word">{BAND_WORDS[band]}</span>}
    </span>
  );
}

/** A definition list of label / value pairs (job facts, application facts). */
export function Facts({ items }: { items: readonly { label: string; value: ReactNode }[] }) {
  return (
    <dl className="facts">
      {items.map((i) => (
        <div key={i.label} className="fact">
          <dt>{i.label}</dt>
          <dd>{i.value}</dd>
        </div>
      ))}
    </dl>
  );
}
