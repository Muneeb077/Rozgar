/**
 * Tracker: the folder that holds Tracker.xlsx. Main shows the native folder dialog
 * (`settings.chooseTrackerFolder`); the renderer never supplies a path. Tracker notices from main
 * (cloud-synced folder, re-saved as .numbers) are shown here as well as in the notice bar.
 */
import { useCallback } from 'react';
import type { AppNotice } from '../../../../shared/contracts';
import { Badge, Button, call, dismissNotice, Facts, formatDateTime, Icon, loadNotices, useAction, useIpc, useToast } from '../../ui';
import { Group } from './parts';

const TRACKER_KINDS: readonly AppNotice['kind'][] = ['tracker_cloud_folder', 'tracker_numbers'];

export function TrackerPanel({ folder, lastSyncedAt = null, onFolder }: { folder: string | null; lastSyncedAt?: string | null; onFolder: (folder: string) => void }) {
  const toast = useToast();
  const notices = useIpc(loadNotices, []);
  const { reload, setData } = notices;
  const trackerNotices = (notices.data ?? []).filter((n) => TRACKER_KINDS.includes(n.kind));
  const onError = useCallback((e: { message: string }) => toast({ tone: 'error', message: e.message }), [toast]);

  const choose = useAction(async () => {
    const r = await call('settings.chooseTrackerFolder');
    if (!r) {
      toast('No folder chosen. The tracker folder did not change.');
      return;
    }
    onFolder(r.folder);
    reload();
    toast({ tone: 'success', message: 'Tracker folder saved.' });
  }, { onError });
  const dismiss = useAction(async (id: string) => {
    await dismissNotice(id);
    setData((all) => all?.filter((n) => n.id !== id));
  }, { onError });

  return (
    <div className="settings-stack">
      <Group
        title="Tracker.xlsx"
        description="Rozgar keeps a spreadsheet of your applications in this folder. Change a Status there (Interview, Rejected, Offer) and Rozgar picks it up when it starts, when you switch back to it (at most every 30 seconds) and with every search."
      >
        <Facts
          items={[
            {
              label: 'Folder',
              value: folder ? (
                <span className="settings-path" data-testid="tracker-folder">
                  {folder}
                </span>
              ) : (
                <Badge tone="progress" icon="alert">
                  Not chosen yet
                </Badge>
              ),
            },
            { label: 'File', value: folder ? 'Tracker.xlsx' : '—' },
            // M4-1 (B3-06): the last sync that read the file.
            {
              label: 'Last synced',
              value: (
                <span data-testid="tracker-last-synced">
                  {lastSyncedAt ? formatDateTime(lastSyncedAt) : folder ? 'Not since Rozgar started' : '—'}
                </span>
              ),
            },
          ]}
        />
        <div className="settings-actions-row">
          <Button variant={folder ? 'secondary' : 'primary'} onClick={() => void choose.run()} busy={choose.pending}>
            {folder ? 'Choose another folder…' : 'Choose folder…'}
          </Button>
        </div>
        <p className="field-hint">
          Pick a folder on this computer. A folder synced by iCloud Drive, OneDrive, Dropbox or Google Drive can end up with conflicting copies
          of the file; Rozgar warns you if it sees one. Keep the file as .xlsx: Numbers can open it, but saving it as .numbers stops the sync.
        </p>
      </Group>

      {trackerNotices.length > 0 ? (
        <Group title="Tracker warnings">
          <ul className="settings-notices" data-testid="tracker-notices">
            {trackerNotices.map((n) => (
              <li key={n.id} className="settings-callout tone-callout-warn">
                <Icon name="alert" size={16} />
                <div>
                  <p>{n.message}</p>
                  <p className="settings-muted">{formatDateTime(n.at)}</p>
                </div>
                <Button size="sm" variant="ghost" onClick={() => void dismiss.run(n.id)} aria-label={`Dismiss: ${n.message.slice(0, 80)}`}>
                  Dismiss
                </Button>
              </li>
            ))}
          </ul>
        </Group>
      ) : null}
    </div>
  );
}
