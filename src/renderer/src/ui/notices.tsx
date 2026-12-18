/**
 * The global notice bar: start-up messages from main (`app.notices()` / `app.dismissNotice()`, M3-0b),
 * e.g. "Google did not confirm revoking Rozgar's Gmail access" after a wipe, "Tracker.xlsx was
 * re-saved as .numbers", or a closed posting with an open application. Re-fetched every minute,
 * whenever the window regains focus, and right after a call that may raise one (B3-A08: `call()`
 * fires `refreshNotices()` after settings / tracker folder / Gmail / wipe / run-now calls; screens
 * call it when a discovery run ends).
 */
import { useCallback, useEffect } from 'react';
import type { AppNotice } from '../../../shared/contracts/ipc';
import { Icon } from './Icon';
import { call, NOTICES_CHANGED_EVENT, useAction, useIpc } from './ipc';
import { useToast } from './Toast';

export type { AppNotice };

/**
 * Same value as `GOOGLE_THIRD_PARTY_ACCESS_URL` in `shared/contracts/ipc.ts` (a unit test keeps them
 * equal). Copied because importing a value from that module would bundle zod into the renderer.
 */
export const GOOGLE_THIRD_PARTY_ACCESS_URL = 'https://myaccount.google.com/connections';

export function loadNotices(): Promise<AppNotice[]> {
  return call('app.notices');
}

export async function dismissNotice(id: string): Promise<void> {
  await call('app.dismissNotice', { id });
}

const KIND_LABEL: Record<AppNotice['kind'], string> = {
  gmail_not_revoked: 'Gmail access',
  tracker_numbers: 'Tracker file',
  tracker_cloud_folder: 'Tracker folder',
  info: 'Notice',
};

/** An in-app action for one notice (e.g. M5-3's careers-page alert notice opens the Watchlist). */
export interface NoticeAction {
  label: string;
  run: () => void;
}

export function NoticeBar({ actionFor }: { actionFor?: (notice: AppNotice) => NoticeAction | null } = {}) {
  const toast = useToast();
  const notices = useIpc(loadNotices, [], { pollMs: 60_000 });
  const { setData, reload } = notices;
  useEffect(() => {
    window.addEventListener('focus', reload);
    window.addEventListener(NOTICES_CHANGED_EVENT, reload);
    return () => {
      window.removeEventListener('focus', reload);
      window.removeEventListener(NOTICES_CHANGED_EVENT, reload);
    };
  }, [reload]);
  const onError = useCallback((e: { message: string }) => toast({ tone: 'error', message: e.message }), [toast]);
  const dismiss = useAction(
    async (id: string) => {
      await dismissNotice(id);
      setData((all) => all?.filter((n) => n.id !== id));
    },
    { onError },
  );
  const open = useAction(async () => {
    const { opened } = await call('app.openExternal', { url: GOOGLE_THIRD_PARTY_ACCESS_URL });
    if (!opened) toast('The Google account page was not opened.');
  }, { onError });

  const list = notices.data ?? [];
  if (list.length === 0) return null;
  return (
    <section className="notice-bar" aria-label="Notices" data-testid="notice-bar">
      <ul>
        {list.map((n) => (
          <li key={n.id} className={`notice notice-${n.kind}`}>
            <Icon name={n.kind === 'info' ? 'info' : 'alert'} size={16} />
            <p>
              <strong>{KIND_LABEL[n.kind]}: </strong>
              {n.message}
            </p>
            {(() => {
              const action = actionFor?.(n);
              return action ? (
                <button type="button" className="btn btn-ghost btn-sm" onClick={action.run}>
                  <span>{action.label}</span>
                </button>
              ) : null;
            })()}
            {n.kind === 'gmail_not_revoked' ? (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void open.run()}>
                <Icon name="external" size={14} />
                <span>Open Google account access</span>
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => void dismiss.run(n.id)}
              aria-label={`Dismiss notice: ${n.message.slice(0, 80)}`}
              disabled={dismiss.pending}
            >
              <Icon name="x" size={14} />
              <span>Dismiss</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
