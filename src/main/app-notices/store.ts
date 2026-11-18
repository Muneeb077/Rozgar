/**
 * App notices (M3-0b, B2-12 and similar): messages main wants the user to see until they dismiss
 * them, served by `app.notices` / `app.dismissNotice`.
 *
 * - Stored in the encrypted DB (`app_notice`). The id is a stable key of the condition, so raising
 *   the same condition again is a no-op, a dismissed notice stays dismissed while its condition
 *   lasts, and `resolve` (condition gone) deletes it so a later recurrence shows again.
 * - When there is no DB to write to (right after a data wipe, before the relaunch) notices go to a
 *   small JSON file in userData (`PENDING_NOTICES_FILE`), imported and deleted on the next start.
 *   The file holds only kind, fixed message and time: no personal data, no secrets.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AppNoticeSchema, type AppNotice } from '../../shared/contracts';
import type { RozgarOrm } from '../db/client';
import { appNotice } from '../db/schema';
import type { Logger } from '../log/logger';
import { writePrivateFileAtomic } from '../paths';

export const PENDING_NOTICES_FILE = 'pending-notices.json';
/** Most notices kept / returned. */
export const MAX_NOTICES = 200;
const MAX_PENDING_BYTES = 64 * 1024;

export type NoticeKind = AppNotice['kind'];

export interface NoticeStore {
  /** Undismissed notices, oldest first. */
  list(): AppNotice[];
  /** Adds the notice unless one with this id exists (shown or dismissed). */
  raise(id: string, kind: NoticeKind, message: string): void;
  /** The condition is gone: deletes the notice `id`, or every notice whose id starts with `prefix*`. */
  resolve(idOrPrefix: string): void;
  /** Hides the notice; unknown ids are ignored. */
  dismiss(id: string): void;
  /** Moves notices written while there was no DB (`writePendingNotices`) into the DB. */
  importPending(): number;
}

export interface NoticeStoreDeps {
  orm: RozgarOrm;
  userData: string;
  now?: () => Date;
  log?: Logger;
}

const PendingFileSchema = z.object({ notices: z.array(AppNoticeSchema).max(20) });

/**
 * For the wipe: writes notices to the pending file (no DB exists at that point). Never throws;
 * returns false when the file could not be written.
 */
export function writePendingNotices(userData: string, notices: readonly AppNotice[]): boolean {
  try {
    writePrivateFileAtomic(join(userData, PENDING_NOTICES_FILE), JSON.stringify({ notices: notices.slice(0, 20) }));
    return true;
  } catch {
    return false;
  }
}

/**
 * B3-B03: reads the pending file only when it is a regular file (not a symlink, FIFO, device or
 * directory) of at most `MAX_PENDING_BYTES`. `lstat` first, then a non-blocking, no-follow open
 * re-checked with `fstat` (the path may change in between), and a read capped at the limit.
 * Throws when nothing is at the path; null for anything else that is not read.
 */
function readPendingFile(file: string): string | null {
  const st = lstatSync(file); // throws ENOENT: no pending file
  if (!st.isFile() || st.size > MAX_PENDING_BYTES) return null;
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch {
    return null;
  }
  try {
    const fst = fstatSync(fd);
    if (!fst.isFile() || fst.size > MAX_PENDING_BYTES) return null;
    const buf = Buffer.alloc(MAX_PENDING_BYTES + 1);
    let off = 0;
    while (off < buf.length) {
      const n = readSync(fd, buf, off, buf.length - off, off);
      if (n === 0) break;
      off += n;
    }
    return off > MAX_PENDING_BYTES ? null : buf.subarray(0, off).toString('utf8');
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/** Removes the pending file after any attempt (a directory is renamed aside). Never throws. */
function discardPendingFile(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch {
    try {
      renameSync(file, `${file}.invalid-${Date.now()}`);
    } catch {
      // Nothing more to do; the next start ignores it again without reading it.
    }
  }
}

export function createNoticeStore(deps: NoticeStoreDeps): NoticeStore {
  const { orm } = deps;
  const now = deps.now ?? (() => new Date());
  const log = deps.log?.child('notices');

  const insert = (n: AppNotice) => {
    const count = orm.select({ n: sql<number>`count(*)` }).from(appNotice).get()?.n ?? 0;
    if (count >= MAX_NOTICES) return;
    orm
      .insert(appNotice)
      .values({ id: n.id, kind: n.kind, message: n.message.slice(0, 2000), at: n.at })
      .onConflictDoNothing()
      .run();
  };

  return {
    list() {
      return orm
        .select()
        .from(appNotice)
        .where(isNull(appNotice.dismissedAt))
        .orderBy(asc(appNotice.at), asc(appNotice.id))
        .limit(MAX_NOTICES)
        .all()
        .map((r) => ({ id: r.id, kind: r.kind, message: r.message, at: r.at }));
    },

    raise(id, kind, message) {
      const n = AppNoticeSchema.parse({ id: id.slice(0, 200), kind, message: message.slice(0, 2000), at: now().toISOString() });
      insert(n);
    },

    resolve(idOrPrefix) {
      if (!idOrPrefix.endsWith('*')) {
        orm.delete(appNotice).where(eq(appNotice.id, idOrPrefix)).run();
        return;
      }
      const prefix = idOrPrefix.slice(0, -1);
      const ids = orm
        .select({ id: appNotice.id })
        .from(appNotice)
        .all()
        .map((r) => r.id)
        .filter((id) => id.startsWith(prefix));
      if (ids.length > 0) orm.delete(appNotice).where(inArray(appNotice.id, ids)).run();
    },

    dismiss(id) {
      orm.update(appNotice).set({ dismissedAt: now().toISOString() }).where(and(eq(appNotice.id, id), isNull(appNotice.dismissedAt))).run();
    },

    importPending() {
      const file = join(deps.userData, PENDING_NOTICES_FILE);
      let raw: string | null;
      try {
        raw = readPendingFile(file);
      } catch {
        // B3-B03: nothing at the path (the usual case at start-up).
        return 0;
      }
      if (raw === null) {
        // Not a small regular file (symlink, FIFO, device, directory, oversized) or unreadable: never
        // read, and removed so it is not retried at every start.
        log?.warn('pending notices file ignored (not a small regular file)');
        discardPendingFile(file);
        return 0;
      }
      let imported = 0;
      try {
        if (raw.length <= MAX_PENDING_BYTES) {
          const parsed = PendingFileSchema.safeParse(JSON.parse(raw));
          if (parsed.success) {
            for (const n of parsed.data.notices) {
              insert(n);
              imported++;
            }
          } else {
            log?.warn('pending notices file ignored (invalid)');
          }
        }
      } catch {
        log?.warn('pending notices file ignored (unreadable)');
      } finally {
        discardPendingFile(file);
      }
      return imported;
    },
  };
}
