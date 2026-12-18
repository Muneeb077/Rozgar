/**
 * M5-3: the change-alert channels of the watchlist: `watchlist.alertsList`, `watchlist.alertsDismiss`,
 * `watchlist.checkNow` and `watchlist.openPage`. M5-1's `handlers.ts` owns the import and list channels
 * and the one `watchlist.summary` (B5-A01: the same needs-review count as the table's totals).
 *
 * Dismissing the last unread alert also resolves the watcher's "new tech mentions" notice (B5-A12).
 *
 * `openPage` takes a company id only: the URL is the stored `careersUrl` (an `http:` link opens as
 * `https:`), opened through `external-links.ts` (https, public host, confirmation for unknown hosts).
 */
import { IpcHandlerError, type IpcHandlers, type IpcSenderEvent } from '../ipc/router';
import type { WatchAlertRepo } from '../repos/watchlist';
import { fetchUrlOf, WATCHER_NOTICE_PREFIX, type WatcherNotices, type WatcherService } from '../watcher/service';
import type { WatcherStore } from '../watcher/store';

export interface WatchlistAlertHandlerDeps {
  alerts: Pick<WatchAlertRepo, 'list' | 'dismiss' | 'dismissAll' | 'unreadCount'>;
  watcher: Pick<WatcherService, 'start'>;
  store: Pick<WatcherStore, 'careersUrl'>;
  /** The app-notices store: the watcher's notice goes once no alert is unread. */
  notices?: Pick<WatcherNotices, 'resolve'>;
  /** `app.openExternal`'s opener (`createExternalLinkOpener`). */
  openExternal(url: string, sender: IpcSenderEvent['sender'] | undefined): Promise<{ opened: boolean }>;
  now?: () => Date;
}

const CURSOR_RE = /^a([1-9][0-9]{0,15})$/;

/** Opaque alert-list cursor: the id the next page starts below. */
export function alertCursor(id: number): string {
  return `a${id}`;
}

function parseCursor(cursor: string | undefined): number | undefined {
  if (cursor === undefined) return undefined;
  const m = CURSOR_RE.exec(cursor);
  const id = m ? Number(m[1]) : Number.NaN;
  if (!Number.isSafeInteger(id)) throw new IpcHandlerError('That list position is no longer valid. Reload the alerts.');
  return id;
}

export function registerWatchlistAlertHandlers(handlers: IpcHandlers, deps: WatchlistAlertHandlerDeps): void {
  const now = deps.now ?? (() => new Date());

  handlers['watchlist.alertsList'] = ({ includeDismissed, limit, cursor }) => {
    const beforeId = parseCursor(cursor);
    const rows = deps.alerts.list({ includeDismissed, limit: limit + 1, ...(beforeId !== undefined ? { beforeId } : {}) });
    const alerts = rows.slice(0, limit);
    const last = alerts.at(-1);
    return { alerts, nextCursor: rows.length > limit && last ? alertCursor(last.id) : null };
  };

  handlers['watchlist.alertsDismiss'] = (input) => {
    const at = now().toISOString();
    const dismissed = 'all' in input ? deps.alerts.dismissAll(at) : deps.alerts.dismiss(input.ids, at);
    if (deps.notices && deps.alerts.unreadCount() === 0) deps.notices.resolve(`${WATCHER_NOTICE_PREFIX}:*`);
    return { dismissed };
  };

  handlers['watchlist.checkNow'] = ({ companyId }) => deps.watcher.start('manual', companyId === undefined ? {} : { companyId });

  handlers['watchlist.openPage'] = async ({ companyId }, { event }) => {
    const stored = deps.store.careersUrl(companyId);
    const target = stored === null ? null : fetchUrlOf(stored);
    if (target === null) throw new IpcHandlerError('This company has no careers page link.');
    return deps.openExternal(target.url, event.sender);
  };
}
