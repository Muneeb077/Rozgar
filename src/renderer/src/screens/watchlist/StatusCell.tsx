/**
 * The Status column: OK / Needs review: reason / Unreachable: reason / Off, always icon + words.
 * An archived company (its board or page answered "not found") reads "Gone" whatever else it says
 * (B5-A13): Rozgar no longer checks it until the user saves a new link.
 */
import type { WatchlistEntry } from '../../../../shared/contracts';
import { Badge, type IconName, type Tone } from '../../ui';
import { entryStatus, REASON_SHORT, REASON_TEXT, STATUS_LABELS, type EntryStatus } from './model';

const LOOK: Record<EntryStatus, { tone: Tone; icon: IconName }> = {
  ok: { tone: 'good', icon: 'check' },
  needs_review: { tone: 'progress', icon: 'alert' },
  unreachable: { tone: 'danger', icon: 'x' },
  off: { tone: 'neutral', icon: 'minus' },
};

/** The short "Gone" sub-line, and the longer text for the tooltip and the company dialog. */
export function goneText(e: Pick<WatchlistEntry, 'watchMode'>): { short: string; long: string } {
  return e.watchMode === 'board'
    ? { short: 'Board not found', long: 'This job board no longer exists, so Rozgar stopped checking it. Paste a new link to watch the company again.' }
    : { short: 'Page not found', long: 'This careers page no longer exists, so Rozgar stopped checking it. Paste a new link to watch the company again.' };
}

export function StatusCell({ entry }: { entry: Pick<WatchlistEntry, 'enabled' | 'watchStatus' | 'watchStatusReason' | 'archivedAt' | 'watchMode'> }) {
  if (entry.archivedAt !== null) {
    const gone = goneText(entry);
    return (
      <span className="cell-role" title={gone.long} data-testid="status-gone">
        <span>
          <Badge tone="danger" icon="x">
            Gone
          </Badge>
        </span>
        <span className="cell-sub">{gone.short}</span>
      </span>
    );
  }
  const status = entryStatus(entry);
  const look = LOOK[status];
  const reason = status === 'needs_review' || status === 'unreachable' ? entry.watchStatusReason : null;
  return (
    <span className="cell-role" title={reason ? REASON_TEXT[reason] : undefined}>
      <span>
        <Badge tone={look.tone} icon={look.icon}>
          {STATUS_LABELS[status]}
        </Badge>
      </span>
      {reason ? <span className="cell-sub">{REASON_SHORT[reason]}</span> : null}
    </span>
  );
}
