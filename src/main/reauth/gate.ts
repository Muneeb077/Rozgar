/**
 * ReauthGate (M2-4, decision 2026-11-11): sensitive changes (replace or remove an API key,
 * connect or disconnect Gmail, wipe) need the OS user to prove presence first: Touch ID, the OS
 * password, Windows Hello, or, when none of those exist, a native confirmation (see `./prompts.ts`).
 *
 * The gate is internal to main (not an IPC channel). A renderer can never answer it: the prompt is
 * shown by the OS or by main's own native dialog.
 *
 * The user approves exactly what runs (B2-B06):
 * - One successful prompt opens a grace window (at most 60 s) for **that action kind only**; approving
 *   "replace a saved API key" never pre-approves a wipe.
 * - Concurrent requests for the **same** action share one prompt; if that prompt fails they all fail.
 *   A request for a different action never joins an open prompt: it waits in a queue and then gets
 *   its own prompt with its own reason (one OS prompt on screen at a time).
 * - An approval is discarded for a requester whose window closed while the prompt was up
 *   (`senderAlive`, plus the prompter's own check).
 * - A failed, cancelled or impossible prompt (no window) throws {@link ReauthDeniedError}.
 */
import { IpcHandlerError } from '../ipc/router';
import type { Logger } from '../log/logger';

export const REAUTH_ACTIONS = [
  'secrets.replace',
  'secrets.clear',
  'gmail.connect',
  'gmail.disconnect',
  'data.wipe',
  /** B3-B05 (user decision 2026-11-17): the zip holds the decrypted "very high" Profile fields. */
  'data.export',
  /** `settings.set` that turns local-only AI mode off or moves a task to a cloud provider. */
  'settings.cloudAi',
] as const;
export type ReauthAction = (typeof REAUTH_ACTIONS)[number];

/**
 * What the OS prompt says. macOS shows Touch ID as "Rozgar is trying to <reason>." and the password
 * sheet as "<reason>", so each reads as a lower-case verb phrase.
 */
export const REAUTH_REASONS: Record<ReauthAction, string> = {
  'secrets.replace': 'replace a saved API key',
  'secrets.clear': 'remove a saved API key',
  'gmail.connect': 'connect your Gmail account',
  'gmail.disconnect': 'disconnect your Gmail account',
  'data.wipe': 'delete all Rozgar data on this computer',
  'data.export': 'export your data including encrypted profile fields',
  'settings.cloudAi': 'send your resume and job text to a cloud AI',
};

/** Hard upper bound of the grace window (card: ≤ 60 s). */
export const MAX_REAUTH_GRACE_MS = 60_000;

export const REAUTH_DENIED_MESSAGE = 'Rozgar could not confirm it is you. Nothing was changed.';
/** B3-B05: a cancelled export prompt writes no file. */
export const REAUTH_EXPORT_DENIED_MESSAGE = 'Rozgar could not confirm it is you. Nothing was exported.';
const deniedMessage = (action: ReauthAction): string => (action === 'data.export' ? REAUTH_EXPORT_DENIED_MESSAGE : REAUTH_DENIED_MESSAGE);

export class ReauthDeniedError extends IpcHandlerError {
  constructor(message = REAUTH_DENIED_MESSAGE) {
    super(message);
    this.name = 'ReauthDeniedError';
  }
}

export interface ReauthPromptRequest<S> {
  action: ReauthAction;
  reason: string;
  /** The requester (the renderer's WebContents in production). */
  sender: S;
}

/** Shows the strongest available OS prompt. Resolves true only when the user passed it. */
export type ReauthPrompter<S> = (request: ReauthPromptRequest<S>) => Promise<boolean>;

export interface ReauthGate<S> {
  /** Resolves when the user is confirmed (prompt or grace window); otherwise throws ReauthDeniedError. */
  require(action: ReauthAction, sender: S): Promise<void>;
  /** Ends every grace window now (e.g. after a wipe). */
  clearGrace(): void;
}

export interface ReauthGateOptions<S> {
  prompt: ReauthPrompter<S>;
  /** Default and maximum 60 s; values above the maximum are clamped. 0 disables the window. */
  graceMs?: number;
  now?: () => number;
  /**
   * The requester still exists (production: its window is open). Checked after a successful prompt
   * for every request that waited on it; false discards the approval for that request.
   */
  senderAlive?: (sender: S) => boolean;
  log?: Logger;
}

export function createReauthGate<S>(options: ReauthGateOptions<S>): ReauthGate<S> {
  const graceMs = Math.max(0, Math.min(MAX_REAUTH_GRACE_MS, options.graceMs ?? MAX_REAUTH_GRACE_MS));
  const now = options.now ?? Date.now;
  /** Last successful prompt per action kind. */
  const confirmedAt = new Map<ReauthAction, number>();
  /** The prompt on screen or queued for each action kind (at most one per kind). */
  const open = new Map<ReauthAction, Promise<boolean>>();
  /** Prompts run one at a time, in request order. */
  let tail: Promise<unknown> = Promise.resolve();

  const inGrace = (action: ReauthAction): boolean => {
    const at = confirmedAt.get(action);
    if (at === undefined || graceMs === 0) return false;
    const age = now() - at;
    // A clock that went backwards never extends the window.
    return age >= 0 && age < graceMs;
  };

  async function runPrompt(action: ReauthAction, sender: S): Promise<boolean> {
    try {
      return (await options.prompt({ action, reason: REAUTH_REASONS[action], sender })) === true;
    } catch (err) {
      options.log?.warn('reauth prompt failed', { action, error: err instanceof Error ? err.name : 'unknown' });
      return false;
    }
  }

  const alive = (sender: S): boolean => {
    if (!options.senderAlive) return true;
    try {
      return options.senderAlive(sender) === true;
    } catch {
      return false;
    }
  };

  return {
    async require(action, sender) {
      if (!(REAUTH_ACTIONS as readonly string[]).includes(action)) throw new ReauthDeniedError();
      if (inGrace(action)) {
        options.log?.info('reauth: within grace window', { action });
        return;
      }
      let prompt = open.get(action);
      if (prompt === undefined) {
        // Never joins a prompt for another action: it runs after the prompts already asked for.
        const mine: Promise<boolean> = tail
          .then(() => runPrompt(action, sender))
          .then((ok) => {
            if (ok) confirmedAt.set(action, now());
            if (open.get(action) === mine) open.delete(action);
            return ok;
          });
        open.set(action, mine);
        tail = mine;
        prompt = mine;
      }
      let ok = await prompt;
      if (ok && !alive(sender)) {
        options.log?.info('reauth: requester closed during the prompt', { action });
        ok = false;
      }
      options.log?.info(ok ? 'reauth confirmed' : 'reauth denied', { action });
      if (!ok) throw new ReauthDeniedError(deniedMessage(action));
    },
    clearGrace() {
      confirmedAt.clear();
    },
  };
}
