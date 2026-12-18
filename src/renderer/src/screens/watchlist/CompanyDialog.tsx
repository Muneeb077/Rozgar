/**
 * One watched company (M5-4 §3 row actions): what Rozgar watches and why it may need review, the
 * on/off switch, Edit link (main re-classifies the new link; the dialog shows the resulting mode),
 * Open page, Remove from the watchlist and, when the watcher found one, Use job board.
 */
import { useState, type FormEvent } from 'react';
import type { WatchlistEntry } from '../../../../shared/contracts';
import { Badge, Button, call, Checkbox, Dialog, Facts, formatDateTime, Icon, PROVINCE_LABELS, relativeTime, TextInput, useAction, useToast, type UiError } from '../../ui';
import { ATS_LABELS, careersUrlError, entryStatus, placeText, REASON_TEXT, watchingLabel } from './model';
import { goneText, StatusCell } from './StatusCell';

export interface CompanyDialogProps {
  entry: WatchlistEntry;
  onClose: () => void;
  /** The saved entry from main (switch, new link, accepted board). */
  onChanged: (entry: WatchlistEntry) => void;
  onToggle: (entry: WatchlistEntry, enabled: boolean) => void;
  toggling: boolean;
  onOpenPage: (entry: WatchlistEntry) => void;
  opening: boolean;
  /** Asks the screen to confirm and remove the company from the watchlist. */
  onRemove: (entry: WatchlistEntry) => void;
}

export function CompanyDialog({ entry, onClose, onChanged, onToggle, toggling, onOpenPage, opening, onRemove }: CompanyDialogProps) {
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [link, setLink] = useState(entry.careersUrl ?? '');
  const [tried, setTried] = useState(false);
  const [saveError, setSaveError] = useState<UiError | null>(null);
  const status = entryStatus(entry);
  const reason = entry.watchStatusReason;
  const gone = entry.archivedAt !== null;

  const save = useAction(
    async (careersUrl: string) => {
      const next = await call('watchlist.update', { companyId: entry.id, careersUrl });
      onChanged(next);
      setEditing(false);
      setTried(false);
      toast({ tone: 'success', message: `Link saved. ${modeSentence(next)}` });
    },
    { onError: setSaveError },
  );
  const accept = useAction(
    async () => {
      const next = await call('watchlist.acceptSuggestion', { companyId: entry.id });
      onChanged(next);
      toast({ tone: 'success', message: `${next.name}: ${modeSentence(next)}` });
    },
    { onError: (e) => toast({ tone: 'error', message: e.message }) },
  );

  const clientError = careersUrlError(link);
  const fieldError = tried && clientError ? clientError : saveError ? (saveError.issues.find((i) => i.path.includes('careersUrl'))?.message ?? saveError.message) : undefined;
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    setSaveError(null);
    if (clientError) return;
    void save.run(link.trim());
  };

  return (
    <Dialog open title={entry.name} onClose={onClose}>
      <div className="wl-company" data-testid="company-dialog">
        <Facts
          items={[
            { label: 'Where', value: placeText(entry.province, entry.city, PROVINCE_LABELS) },
            { label: 'Watching', value: <span data-testid="company-watching">{watchingLabel(entry)}</span> },
            { label: 'Status', value: <StatusCell entry={entry} /> },
            { label: 'Last checked', value: entry.lastCheckedAt ? <span title={formatDateTime(entry.lastCheckedAt)}>{relativeTime(entry.lastCheckedAt)}</span> : 'Never' },
          ]}
        />
        <p className="wl-company-mode">{modeSentence(entry)}</p>
        {gone ? (
          <p className="wl-company-reason" data-testid="company-reason">
            <Icon name="alert" size={14} /> {goneText(entry).long}
          </p>
        ) : reason && status !== 'ok' ? (
          <p className="wl-company-reason" data-testid="company-reason">
            <Icon name="alert" size={14} /> {REASON_TEXT[reason]}
          </p>
        ) : null}
        {entry.careersUrl ? (
          <p className="wl-company-link">
            <span className="field-label">Link</span>
            <span className="wl-url">{entry.careersUrl}</span>
          </p>
        ) : null}

        {entry.suggestedBoard ? (
          <div className="wl-suggest" data-testid="company-suggestion">
            <p>
              <Badge tone="teal" icon="star">
                Job board found
              </Badge>{' '}
              This page embeds a {ATS_LABELS[entry.suggestedBoard.atsType]} board, so Rozgar can read its jobs directly.
            </p>
            <Button size="sm" variant="primary" onClick={() => void accept.run()} busy={accept.pending}>
              Use job board
            </Button>
          </div>
        ) : null}

        <Checkbox
          label="Watch this company"
          hint={gone ? 'Gone: paste a new link to watch it again.' : entry.enabled ? 'Rozgar checks it on its schedule.' : 'Off: Rozgar does not check it.'}
          checked={entry.enabled}
          disabled={toggling || gone}
          onChange={(on) => onToggle(entry, on)}
        />

        {editing ? (
          <form className="wl-edit" onSubmit={onSubmit} noValidate data-testid="edit-link-form">
            <TextInput
              label="Careers page or job-board link"
              hint="Rozgar checks the link and decides how to watch it: a job board it can read, or a careers page it watches for changes."
              type="url"
              value={link}
              maxLength={2048}
              onChange={(e) => {
                setLink(e.target.value);
                setSaveError(null);
              }}
              error={fieldError}
              autoFocus
            />
            <div className="wl-edit-actions">
              <Button
                onClick={() => {
                  setEditing(false);
                  setTried(false);
                  setSaveError(null);
                  setLink(entry.careersUrl ?? '');
                }}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" icon="check" busy={save.pending}>
                Save link
              </Button>
            </div>
          </form>
        ) : null}
      </div>
      <div className="wl-company-actions">
        {!editing ? (
          <Button size="sm" onClick={() => setEditing(true)}>
            Edit link
          </Button>
        ) : null}
        {entry.careersUrl ? (
          <Button size="sm" icon="external" onClick={() => onOpenPage(entry)} busy={opening}>
            Open page
          </Button>
        ) : null}
        <Button size="sm" variant="danger" icon="x" onClick={() => onRemove(entry)} data-testid="company-dialog-remove">
          Remove from watchlist
        </Button>
      </div>
    </Dialog>
  );
}

/** What Rozgar does with the company, after a save or an accepted suggestion. */
export function modeSentence(e: Pick<WatchlistEntry, 'watchMode' | 'atsType' | 'enabled'>): string {
  const what = e.watchMode === 'board' ? `Rozgar reads its ${ATS_LABELS[e.atsType]} job board.` : 'Rozgar watches this careers page for changes.';
  return e.enabled ? what : `${what} It is switched off.`;
}
