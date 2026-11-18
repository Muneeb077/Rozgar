/**
 * `data.wipe` handler (SECURITY §4.12), free of Electron imports. The renderer's literal `WIPE` is not
 * enough: main shows its own native confirmation listing what will be deleted, modal to the window
 * that asked (TesterB note 4), so a compromised renderer cannot destroy the user's data on its own.
 */
import { lstatSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { IPC_CHANNEL_NAMES, type IpcChannelName } from '../../shared/contracts/ipc-channels';
import { IpcHandlerError, type IpcHandlers } from '../ipc/router';
import type { Logger } from '../log/logger';
import { createAppPaths, writePrivateFileAtomic } from '../paths';
import { WIPE_DESCRIPTION, wipeLocalData } from './bootstrap';

export interface WipeHandlerDeps<S> {
  /** Native confirmation, modal to `sender`'s window. False (or no window) means cancel. */
  confirm(sender: S, items: readonly string[]): Promise<boolean>;
  /** Clears the Electron session (renderer storage, caches) before files are deleted. */
  clearSession?(): Promise<void>;
  /** Closes the core (DB) so its files can be deleted. */
  close(): void;
  /**
   * Revokes Gmail and deletes the files. `gmailRevoked` is false when Google did not confirm the
   * revoke (B2-R08); true when it did or when Gmail was never connected.
   */
  wipe(): Promise<WipeOutcome>;
  /** Restarts into a fresh, empty profile. */
  restart(): void;
  log: Logger;
  /**
   * Global "wiping" gate (B1-RB04). Engaged synchronously when the handler starts, before its first
   * async step, and released only if the user cancels: while it is set every other IPC channel fails.
   */
  gate?: WipeGate;
  /**
   * B4-B06: called right after the user confirmed, before anything is closed or deleted. Writes the
   * "wipe pending" marker ({@link markWipePending}) so a start after an interrupted wipe finishes it.
   */
  markPending?(): void;
  /**
   * B4-B06: receives, once confirmed, a promise that settles when the deleting is over (done or
   * failed), before `restart`. A SIGTERM / SIGINT handler awaits it instead of exiting half-way.
   */
  track?(work: Promise<void>): void;
}

export interface WipeOutcome {
  gmailRevoked: boolean;
}

/** The `data.wipe` result (contract output). */
export interface WipeResult {
  ok: true;
  gmailRevoked: boolean;
}

export const WIPE_CANCELLED_MESSAGE = 'Wipe cancelled. Nothing was deleted.';

export const WIPE_RESETTING_MESSAGE = 'Rozgar is resetting.';

/** The channel that stays reachable while the gate is set. */
const WIPE_CHANNEL: IpcChannelName = 'data.wipe';

export interface WipeGate {
  readonly wiping: boolean;
  engage(): void;
  release(): void;
}

export function createWipeGate(): WipeGate {
  let wiping = false;
  return {
    get wiping() {
      return wiping;
    },
    engage() {
      wiping = true;
    },
    release() {
      wiping = false;
    },
  };
}

/**
 * A view of `handlers` (looked up per call, as the router does) in which every channel except
 * `data.wipe` fails with {@link WIPE_RESETTING_MESSAGE} (code FAILED) while the gate is set.
 */
export function gateHandlers(handlers: IpcHandlers, gate: Pick<WipeGate, 'wiping'>): IpcHandlers {
  const resetting = () => {
    throw new IpcHandlerError(WIPE_RESETTING_MESSAGE);
  };
  const view: Record<string, unknown> = {};
  for (const name of IPC_CHANNEL_NAMES) {
    Object.defineProperty(view, name, {
      enumerable: true,
      get: () => (gate.wiping && name !== WIPE_CHANNEL ? resetting : handlers[name]),
    });
  }
  return view;
}

export function createWipeHandler<S>(deps: WipeHandlerDeps<S>): (sender: S) => Promise<WipeResult> {
  let running = false;
  let done = false;
  return async (sender) => {
    if (running || done) throw new IpcHandlerError('A wipe is already in progress.');
    running = true;
    // Before the first await: nothing else reaches the core from here on (B1-RB04).
    deps.gate?.engage();
    try {
      let confirmed = false;
      try {
        confirmed = await deps.confirm(sender, WIPE_DESCRIPTION);
      } catch {
        confirmed = false;
      }
      if (!confirmed) {
        deps.gate?.release();
        deps.log.info('wipe cancelled');
        throw new IpcHandlerError(WIPE_CANCELLED_MESSAGE);
      }
      done = true;
      // Once confirmed, every step below runs inside one try/finally: the app always restarts, even
      // when close() throws (better-sqlite3 throws while a statement is executing, B1-RB2-06), the
      // session clear fails or deleting fails (RetestB note 3). It never stays up gated on a closed
      // (or half-closed) core; the next start reports whatever is left.
      let outcome: WipeOutcome;
      let settled = (): void => undefined;
      deps.track?.(new Promise<void>((resolve) => (settled = resolve)));
      try {
        deps.log.warn('wipe confirmed');
        try {
          deps.markPending?.();
        } catch {
          // The wipe goes on; only an interrupted one would be left unfinished.
        }
        try {
          deps.close();
        } catch (err) {
          // Still delete: the user confirmed, and the process restarts right after.
          deps.log.error('wipe: closing the core failed', { error: err instanceof Error ? err.name : 'unknown' });
        }
        try {
          await deps.clearSession?.();
        } catch {
          // Files are deleted below either way.
        }
        outcome = await deps.wipe();
      } finally {
        settled();
        deps.restart();
      }
      if (!outcome.gmailRevoked) deps.log.warn('wipe: Google did not confirm the Gmail revoke');
      return { ok: true as const, gmailRevoked: outcome.gmailRevoked === true };
    } finally {
      running = false;
    }
  };
}

/**
 * The wipe's Gmail step (B2-R08, B2-F08). With the Gmail service running, its `wipe()` revokes at
 * Google and reports whether Google confirmed. Without it (start-up failed or has not finished, so
 * nothing can revoke), the result is `false` whenever a token file exists, since its token is
 * deleted unrevoked, and `true` only when there is none (never connected). A file that cannot be
 * checked counts as existing.
 */
export async function wipeGmail(gmail: { wipe(): Promise<{ revoked: boolean }> } | null | undefined, tokenFile: string): Promise<boolean> {
  if (gmail) return (await gmail.wipe()).revoked === true;
  try {
    lstatSync(tokenFile);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException | null)?.code === 'ENOENT';
  }
}

/**
 * B4-B06: the "wipe pending" marker in userData. Written once the user confirmed a wipe and removed
 * with the rest of userData by the wipe's own sweep (`wipeLocalData`). Still there at start-up means
 * the last wipe was interrupted (SIGKILL, power loss, the signal handler's hard-exit timer), and the
 * start finishes it ({@link resumePendingWipe}) before opening anything.
 */
export const WIPE_PENDING_FILE = 'wipe-pending';

export function markWipePending(userData: string, now: Date = new Date()): boolean {
  try {
    writePrivateFileAtomic(join(userData, WIPE_PENDING_FILE), `${now.toISOString()}\n`);
    return true;
  } catch {
    return false;
  }
}

/** True when the marker exists; a marker that cannot be checked counts as present (finish the wipe). */
export function wipePending(userData: string): boolean {
  try {
    lstatSync(join(userData, WIPE_PENDING_FILE));
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException | null)?.code !== 'ENOENT';
  }
}

export function clearWipePending(userData: string): void {
  try {
    rmSync(join(userData, WIPE_PENDING_FILE), { force: true });
  } catch {
    // Checked again at the next start.
  }
}

export interface ResumedWipe {
  /** What `wipeLocalData` reports (labels only). */
  removed: string[];
  /** A Gmail token file existed and was deleted without a revoke at Google (no service runs yet). */
  gmailTokenDeleted: boolean;
}

/**
 * Finishes an interrupted wipe at start-up, before the core opens: the same deletion as `data.wipe`
 * (secrets, DB, keys, logs, the rest of userData, the OS keychain item when `destroyOsKey` is given).
 * Gmail cannot be revoked here (nothing has started), so an existing token file is reported for the
 * "remove access in your Google Account" notice, as `wipeGmail` does without a service.
 */
export async function resumePendingWipe(userData: string, opts: { gmailTokenFile: string; destroyOsKey?: () => Promise<boolean> }): Promise<ResumedWipe> {
  const gmailTokenDeleted = !(await wipeGmail(null, opts.gmailTokenFile));
  const removed = await wipeLocalData(
    createAppPaths(userData),
    // The secrets file is deleted with the other targets; nothing is loaded yet.
    { clearAll: () => Promise.resolve() },
    opts.destroyOsKey ? { keyWrapper: { destroy: opts.destroyOsKey } } : {},
  );
  clearWipePending(userData);
  return { removed, gmailTokenDeleted };
}
