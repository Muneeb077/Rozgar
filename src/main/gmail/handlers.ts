import { IpcHandlerError, type IpcHandlers } from '../ipc/router';
import type { Logger } from '../log/logger';
import { GmailError } from './errors';
import type { GmailService } from './service';

export interface GmailHandlerDeps {
  gmail: GmailService;
  log?: Logger;
  /** `disconnect` ended with `revoked: false` (M3-5): raise the `gmail_not_revoked` app notice. */
  onNotRevoked?: () => void;
}

function toIpcError(err: unknown, fallback: string, log?: Logger): never {
  if (err instanceof GmailError) throw new IpcHandlerError(err.message);
  log?.warn('gmail handler failed', { error: err instanceof Error ? err.name : 'unknown' });
  throw new IpcHandlerError(fallback);
}

/**
 * Registers `gmail.connect` / `gmail.disconnect` / `gmail.status`. Connect and disconnect are
 * reauth-gated by `reauthHandlers` (src/main/reauth). Drafts are created by the application flow in
 * main (`GmailService.createDraft`), never directly from the renderer.
 */
export function registerGmailHandlers(handlers: IpcHandlers, { gmail, log, onNotRevoked }: GmailHandlerDeps): void {
  handlers['gmail.connect'] = async () => {
    try {
      const { email } = await gmail.connect();
      return { connected: true, email };
    } catch (err) {
      return toIpcError(err, 'Gmail could not be connected.', log);
    }
  };
  handlers['gmail.disconnect'] = async () => {
    try {
      // `revoked: false`: the local token is gone but Google did not confirm the revoke (B2-B07); the
      // UI points the user at their Google Account's third-party access page.
      const { revoked } = await gmail.disconnect();
      if (!revoked) {
        try {
          onNotRevoked?.();
        } catch (err) {
          log?.warn('gmail notice not raised', { error: err instanceof Error ? err.name : 'unknown' });
        }
      }
      return { connected: false as const, revoked };
    } catch (err) {
      return toIpcError(err, 'Gmail could not be disconnected.', log);
    }
  };
  handlers['gmail.status'] = () => gmail.status();
}

/** For `registerSettingsHandlers({ gmailStatus })`: the `settings.get` view of the status. */
export function settingsGmailStatus(gmail: GmailService): () => { connected: boolean; email: string | null } {
  return () => {
    const s = gmail.status();
    return { connected: s.connected, email: s.email ?? null };
  };
}
