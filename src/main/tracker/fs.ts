/**
 * The few filesystem operations the tracker needs, behind an interface so tests can simulate a file
 * that Excel holds open. The real implementation writes atomically (temp file in the same folder, fsync,
 * rename) and never changes the permissions of the user's folder.
 */
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, open, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

export interface TrackerFileStat {
  size: number;
  mtimeMs: number;
  isFile: boolean;
  isDirectory: boolean;
  /** The path itself is a symbolic link (the other fields describe its target, if any). */
  isSymlink: boolean;
  mode: number;
  /** Hard-link count of the path itself (B1-RA06); absent from test doubles. */
  nlink?: number;
}

export interface TrackerFs {
  /**
   * Reads a regular file; never follows a symbolic link at `path` (fails with ELOOP on POSIX) and
   * refuses a file with more than one hard link (fails with EMLINK on POSIX).
   */
  readFile(path: string): Promise<Buffer>;
  /** Replaces `path` atomically; a crash leaves either the old or the new file, never a partial one. */
  writeFileAtomic(path: string, data: Uint8Array): Promise<void>;
  /** Null when the path does not exist (a dangling symbolic link exists, with `isSymlink`). */
  stat(path: string): Promise<TrackerFileStat | null>;
  /**
   * Writes `data` to a new file `dest`; fails with EEXIST rather than overwrite `dest` (or follow a
   * symbolic link there). Backups are written from bytes already read, never copied from a path.
   */
  writeFileExclusive(dest: string, data: Uint8Array): Promise<void>;
}

const isEnoent = (err: unknown) => (err as NodeJS.ErrnoException | null)?.code === 'ENOENT';

export function createNodeTrackerFs(platform: NodeJS.Platform = process.platform): TrackerFs {
  return {
    async readFile(path) {
      // O_NOFOLLOW (POSIX): a Tracker.xlsx swapped for a symlink after our check is not read (B1-B07).
      const fh = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        // Checked on the open handle: a hard link swapped in after the service's lstat is refused too.
        if (platform !== 'win32' && (await fh.stat()).nlink > 1) {
          throw Object.assign(new Error('file has more than one hard link'), { code: 'EMLINK' });
        }
        return await fh.readFile();
      } finally {
        await fh.close();
      }
    },

    async writeFileAtomic(path, data) {
      const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
      let existingMode: number | null = null;
      try {
        existingMode = (await stat(path)).mode & 0o777;
      } catch (err) {
        if (!isEnoent(err)) throw err;
      }
      try {
        const fh = await open(tmp, 'wx', 0o600);
        try {
          await fh.writeFile(data);
          await fh.sync();
        } finally {
          await fh.close();
        }
        // Keep the permissions the user's file already had (POSIX; chmod is a no-op on Windows).
        if (existingMode !== null && platform !== 'win32') await chmod(tmp, existingMode);
        await rename(tmp, path);
      } catch (err) {
        await rm(tmp, { force: true }).catch(() => undefined);
        throw err;
      }
    },

    async stat(path) {
      let l;
      try {
        l = await lstat(path);
      } catch (err) {
        if (isEnoent(err)) return null;
        throw err;
      }
      if (!l.isSymbolicLink()) {
        return { size: l.size, mtimeMs: l.mtimeMs, isFile: l.isFile(), isDirectory: l.isDirectory(), isSymlink: false, mode: l.mode, nlink: l.nlink };
      }
      // A link: describe the target (a linked tracker folder is fine), but flag the link itself.
      try {
        const s = await stat(path);
        return { size: s.size, mtimeMs: s.mtimeMs, isFile: s.isFile(), isDirectory: s.isDirectory(), isSymlink: true, mode: s.mode };
      } catch (err) {
        if (!isEnoent(err)) throw err;
        return { size: l.size, mtimeMs: l.mtimeMs, isFile: false, isDirectory: false, isSymlink: true, mode: l.mode };
      }
    },

    async writeFileExclusive(dest, data) {
      const fh = await open(dest, 'wx', 0o600);
      try {
        await fh.writeFile(data);
        await fh.sync();
      } catch (err) {
        await fh.close().catch(() => undefined);
        await rm(dest, { force: true }).catch(() => undefined);
        throw err;
      }
      await fh.close();
    },
  };
}

/**
 * Errors that mean "another program has the file open", worth retrying and then reporting as busy.
 * On Windows Excel's share lock surfaces as EBUSY / EPERM / EACCES; elsewhere EACCES is a real
 * permission problem and is not retried.
 */
export function isLockError(err: unknown, platform: NodeJS.Platform = process.platform): boolean {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  if (code === 'EBUSY' || code === 'EAGAIN' || code === 'ETXTBSY' || code === 'ELOCKED') return true;
  return platform === 'win32' && (code === 'EPERM' || code === 'EACCES');
}
