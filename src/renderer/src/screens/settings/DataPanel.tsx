/**
 * Your data: export (`data.export`: main asks the OS to confirm it is the user, B3-B05, then shows the
 * save dialog; a cancelled check exports nothing) and wipe (`data.wipe`). The wipe
 * needs the typed word WIPE here, then main asks the OS to confirm it is the user and shows its own
 * native confirmation; afterwards Rozgar restarts with an empty profile. If Google did not confirm
 * revoking Gmail, the screen says so and a notice waits for the next start (B2-12).
 *
 * M4-1: how long generated files (resume / cover-letter PDFs, .tex) are kept (`settings.data`,
 * SECURITY §4.1); main deletes older ones at start-up and once a day.
 */
import { useState } from 'react';
import type { Settings } from '../../../../shared/contracts/settings';
import { Button, call, ErrorState, GOOGLE_THIRD_PARTY_ACCESS_URL, Icon, openExternal, TextInput, useAction, useNavigationGuard, useToast } from '../../ui';
import { DEFAULT_ARTIFACT_RETENTION_DAYS, MAX_ARTIFACT_RETENTION_DAYS, MIN_ARTIFACT_RETENTION_DAYS, reauthHint } from './model';
import { Group, NumberField } from './parts';

export const WIPE_WORD = 'WIPE';

/** Settings → Data: keep generated files for N days (7–3650). */
export function RetentionGroup({ days, onSaved }: { days: number; onSaved: (settings: Settings) => void }) {
  const toast = useToast();
  const [draft, setDraft] = useState(days);
  const [valid, setValid] = useState(true);
  const dirty = draft !== days || !valid;
  useNavigationGuard(dirty, 'Your settings changes are not saved yet.');
  const save = useAction(async () => {
    const next = await call('settings.set', { data: { artifactRetentionDays: draft } });
    onSaved(next);
    toast({ tone: 'success', message: `Generated files are kept for ${next.data.artifactRetentionDays} days.` });
  });
  return (
    <Group
      title="Keep generated files"
      description="Resume and cover-letter PDFs and their LaTeX sources that Rozgar made for each application. Older files are deleted when Rozgar starts and once a day."
      testId="retention"
    >
      <NumberField
        label="Keep generated files for"
        unit="days"
        hint={`From ${MIN_ARTIFACT_RETENTION_DAYS} to ${MAX_ARTIFACT_RETENTION_DAYS} days (default ${DEFAULT_ARTIFACT_RETENTION_DAYS}). Files of an application you are still working on (prepared or filled) are kept while you change it. Your database, master resume, content pool and Tracker.xlsx are never deleted.`}
        value={draft}
        min={MIN_ARTIFACT_RETENTION_DAYS}
        max={MAX_ARTIFACT_RETENTION_DAYS}
        onChange={setDraft}
        onValidity={setValid}
      />
      <div className="settings-actions-row">
        <Button onClick={() => setDraft(days)} disabled={draft === days || save.pending}>
          Discard changes
        </Button>
        <Button variant="primary" icon="check" onClick={() => void save.run()} disabled={!valid || draft === days} busy={save.pending}>
          Save
        </Button>
      </div>
      {save.error ? <ErrorState error={save.error} title="Not saved" /> : null}
    </Group>
  );
}

export function DataPanel({
  gmailConnected,
  retentionDays = DEFAULT_ARTIFACT_RETENTION_DAYS,
  onSettings,
}: {
  gmailConnected: boolean;
  retentionDays?: number;
  onSettings?: (settings: Settings) => void;
}) {
  const toast = useToast();
  const [exported, setExported] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [wiped, setWiped] = useState<{ gmailRevoked: boolean } | null>(null);

  const exportData = useAction(async () => {
    const r = await call('data.export');
    if (!r) {
      toast('Export cancelled. Nothing was saved.');
      return;
    }
    setExported(r.path);
    toast({ tone: 'success', message: 'Your data was exported.' });
  });

  const wipe = useAction(async () => {
    const r = await call('data.wipe', { confirm: WIPE_WORD });
    setTyped('');
    setWiped({ gmailRevoked: r.gmailRevoked });
  });

  const openGoogle = useAction(async () => {
    await openExternal(GOOGLE_THIRD_PARTY_ACCESS_URL);
  }, { onError: (e) => toast({ tone: 'error', message: e.message }) });

  if (wiped) {
    return (
      <div className="settings-stack" data-testid="wipe-done">
        <Group title="Everything was deleted">
          <p className="settings-ok" role="status">
            <Icon name="check" size={14} /> Rozgar deleted your data on this computer and is restarting with an empty profile.
          </p>
          {!wiped.gmailRevoked ? (
            <div className="settings-callout tone-callout-warn" role="alert" data-testid="wipe-gmail-not-revoked">
              <Icon name="alert" size={16} />
              <div>
                <p>
                  <strong>Google didn't confirm revoking Rozgar's Gmail access.</strong> Rozgar's copy of the sign-in is deleted, but remove
                  Rozgar in your Google Account, under Security, Third-party access. A reminder appears after the restart.
                </p>
                <div className="settings-callout-actions">
                  <Button size="sm" icon="external" onClick={() => void openGoogle.run()} busy={openGoogle.pending}>
                    Open Google account access
                  </Button>
                </div>
              </div>
            </div>
          ) : null}
        </Group>
      </div>
    );
  }

  const ready = typed.trim() === WIPE_WORD;
  return (
    <div className="settings-stack">
      <RetentionGroup days={retentionDays} onSaved={(next) => onSettings?.(next)} />

      <Group title="Export your data" description="A .zip with your profile, content pool, applications, settings and generated documents. Keys and the Gmail sign-in are never included.">
        <p className="field-hint" data-testid="export-reauth-hint">
          The export includes your encrypted profile answers (self-identification, salary, sponsorship) in readable form. {reauthHint()} Then you
          choose where to save it.
        </p>
        <div className="settings-actions-row">
          <Button icon="doc" onClick={() => void exportData.run()} busy={exportData.pending}>
            Export…
          </Button>
          {exported ? (
            <p className="settings-ok" role="status" data-testid="export-path">
              <Icon name="check" size={14} /> Saved to <span className="settings-path">{exported}</span>
            </p>
          ) : null}
        </div>
        {exportData.error ? <ErrorState error={exportData.error} title="Nothing was exported" /> : null}
      </Group>

      <Group title="Delete everything" description="Removes all Rozgar data from this computer. This cannot be undone." testId="wipe">
        <div className="settings-danger">
          <ul className="settings-list">
            <li>Your profile, content pool, saved answers and applications</li>
            <li>Generated resumes and cover letters, logs and settings</li>
            <li>Every saved key{gmailConnected ? ', and the Gmail sign-in (Rozgar asks Google to revoke it first)' : ''}</li>
            <li>Tracker.xlsx stays in its folder: it is your file</li>
          </ul>
          <TextInput
            label={`Type ${WIPE_WORD} to confirm`}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            className="settings-wipe-input"
            hint={`Next, ${reauthHint().replace(/^\w/, (c) => c.toLowerCase())} Then Rozgar asks once more in a system dialog. Export first if you want a copy.`}
          />
          <div className="settings-actions-row">
            <Button variant="danger" onClick={() => void wipe.run()} disabled={!ready} busy={wipe.pending}>
              Delete everything…
            </Button>
          </div>
          {wipe.error ? <ErrorState error={wipe.error} title="Nothing was deleted" /> : null}
        </div>
      </Group>
    </div>
  );
}
