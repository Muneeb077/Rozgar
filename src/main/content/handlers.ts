/**
 * IPC handlers `content.list/create/update/remove/importTex`. Main shows the native open dialog for
 * `importTex` (injected); the renderer never supplies a path (B0-02).
 */
import { IpcHandlerError, type IpcHandlers } from '../ipc/router';
import type { Logger } from '../log/logger';
import { TexImportError } from '../resume/importer';
import { importMasterTex, readTexFileCapped, TexFileError } from './import';
import { ContentStoreError, type ContentRepo } from './store';

export interface ContentHandlerDeps {
  repo: ContentRepo;
  /** Native open dialog filtered to `.tex`; resolves to the chosen path or null when cancelled. */
  chooseTexFile: () => Promise<string | null>;
  /** Defaults to `readTexFileCapped`. */
  readTexFile?: (path: string) => Promise<{ fileName: string; text: string }>;
  /** Called after the pool changed (e.g. to invalidate match-score caches). */
  onChanged?: () => void;
  log?: Logger;
}

function userError(err: unknown, log: Logger | undefined, what: string): never {
  if (err instanceof ContentStoreError || err instanceof TexFileError || err instanceof TexImportError) {
    throw new IpcHandlerError(err.message);
  }
  log?.warn(`${what} failed`, { error: err instanceof Error ? err.name : 'unknown' });
  throw new IpcHandlerError(`${what} failed`);
}

export function registerContentHandlers(handlers: IpcHandlers, deps: ContentHandlerDeps): void {
  const log = deps.log?.child('content');
  const read = deps.readTexFile ?? ((p: string) => readTexFileCapped(p));
  const changed = () => {
    try {
      deps.onChanged?.();
    } catch {
      // A cache invalidation must never fail the edit.
    }
  };

  handlers['content.list'] = () => deps.repo.list();

  handlers['content.create'] = (input) => {
    try {
      const item = deps.repo.create(input);
      changed();
      return item;
    } catch (err) {
      return userError(err, log, 'Creating the item');
    }
  };

  handlers['content.update'] = (patch) => {
    try {
      const item = deps.repo.update(patch);
      changed();
      return item;
    } catch (err) {
      return userError(err, log, 'Updating the item');
    }
  };

  handlers['content.remove'] = ({ id }) => {
    let removed: boolean;
    try {
      removed = deps.repo.remove(id);
    } catch (err) {
      return userError(err, log, 'Removing the item');
    }
    if (!removed) throw new IpcHandlerError('The content item does not exist');
    changed();
    return { ok: true as const };
  };

  handlers['content.importTex'] = async () => {
    try {
      const path = await deps.chooseTexFile();
      if (path === null) return null;
      const file = await read(path);
      const result = importMasterTex(deps.repo, file.text, file.fileName);
      changed();
      log?.info('master resume imported', { added: result.added, updated: result.updated, skipped: result.skipped });
      return result;
    } catch (err) {
      return userError(err, log, 'Importing the resume');
    }
  };
}
