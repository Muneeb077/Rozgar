/**
 * IPC handlers of the company watchlist (M5-1): `watchlist.importPick`, `watchlist.importCommit`,
 * `watchlist.list`, `watchlist.update`, `watchlist.acceptSuggestion`, `watchlist.summary`. They replace
 * the M5-0 NOT_IMPLEMENTED stubs. The alert channels are M5-3's.
 *
 * No channel takes a path: main shows the open dialog itself (`pickFile`), and only the picked file's
 * base name ever reaches the renderer or the log.
 */
import type { WebContents } from 'electron';
import { IpcHandlerError, type IpcHandlers } from '../ipc/router';
import type { Logger } from '../log/logger';
import { ImportError, type WatchlistImporter } from './import';
import { WatchlistError, type WatchlistService } from './service';

export interface WatchlistHandlerDeps {
  importer: WatchlistImporter;
  service: WatchlistService;
  /** Main's native open dialog (modal to `sender`); the chosen path, or null when cancelled. */
  pickFile: (sender: WebContents | null) => Promise<string | null>;
  log?: Logger;
}

/** User-facing errors become IPC `FAILED` messages; anything else stays INTERNAL. */
async function userErrors<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ImportError || err instanceof WatchlistError) throw new IpcHandlerError(err.message);
    throw err;
  }
}

export function registerWatchlistHandlers(handlers: IpcHandlers, deps: WatchlistHandlerDeps): void {
  handlers['watchlist.importPick'] = (_input, { event }) =>
    userErrors(async () => {
      const path = await deps.pickFile(event.sender ?? null);
      if (path === null) return { cancelled: true as const };
      try {
        return await deps.importer.preview(path);
      } catch (err) {
        deps.log?.warn('watchlist import failed', { kind: err instanceof ImportError ? err.kind : 'internal' });
        throw err;
      }
    });
  handlers['watchlist.importCommit'] = (input) => userErrors(() => deps.importer.commit(input));
  handlers['watchlist.list'] = (input) => userErrors(() => deps.service.list(input));
  handlers['watchlist.update'] = (input) => userErrors(() => deps.service.update(input));
  handlers['watchlist.acceptSuggestion'] = (input) => userErrors(() => deps.service.acceptSuggestion(input.companyId));
  handlers['watchlist.remove'] = (input) => userErrors(() => deps.service.remove(input.companyIds));
  handlers['watchlist.summary'] = () => deps.service.summary();
}
