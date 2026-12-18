/**
 * M5-0: placeholders for the company-watchlist channels. Each one answers NOT_IMPLEMENTED until the
 * card that owns it registers the real handler over it (later registrations replace these):
 * - M5-1 (import, `src/main/watchlist/handlers.ts`): `watchlist.importPick`, `watchlist.importCommit`,
 *   `watchlist.list`, `watchlist.update`, `watchlist.acceptSuggestion`, `watchlist.remove`, `watchlist.summary`;
 * - M5-3 (watcher, alert handlers): `watchlist.alertsList`, `watchlist.alertsDismiss`,
 *   `watchlist.checkNow`, `watchlist.openPage`.
 */
import type { IpcChannelName } from '../../shared/contracts/ipc-channels';
import { IpcNotImplementedError, type IpcHandlers } from './router';

export const WATCHLIST_CHANNELS = [
  'watchlist.importPick',
  'watchlist.importCommit',
  'watchlist.list',
  'watchlist.update',
  'watchlist.acceptSuggestion',
  'watchlist.remove',
  'watchlist.alertsList',
  'watchlist.alertsDismiss',
  'watchlist.checkNow',
  'watchlist.openPage',
  'watchlist.summary',
] as const satisfies readonly IpcChannelName[];

/** Registers a NOT_IMPLEMENTED placeholder for every watchlist channel that has no handler yet. */
export function registerWatchlistStubs(handlers: IpcHandlers): void {
  for (const channel of WATCHLIST_CHANNELS) {
    if (handlers[channel] !== undefined) continue;
    (handlers as Record<string, unknown>)[channel] = () => {
      throw new IpcNotImplementedError(channel);
    };
  }
}
