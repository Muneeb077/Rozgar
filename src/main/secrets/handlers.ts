import { IpcHandlerError, type IpcHandlers } from '../ipc/router';
import type { Logger } from '../log/logger';
import { SecretsStoreError, type SecretsWriter } from './store';

export interface SecretsHandlerDeps {
  /** Write-only view: handlers can never read a secret back (SECURITY §4.2). */
  secrets: SecretsWriter;
  log?: Logger;
}

/**
 * Registers `secrets.set` / `secrets.clear` into the router's handler map. There is deliberately no
 * `secrets.get` channel; outputs carry only `{ name, configured }`.
 */
export function registerSecretsHandlers(handlers: IpcHandlers, { secrets, log }: SecretsHandlerDeps): void {
  handlers['secrets.set'] = async ({ name, value }) => {
    try {
      await secrets.set(name, value);
    } catch (err) {
      log?.warn('secrets.set failed', { name, error: err });
      if (err instanceof SecretsStoreError) throw new IpcHandlerError(err.message);
      throw new IpcHandlerError('The secret could not be saved');
    }
    log?.info('secret stored', { name });
    return { name, configured: secrets.has(name) };
  };
  handlers['secrets.clear'] = async ({ name }) => {
    try {
      await secrets.clear(name);
    } catch (err) {
      log?.warn('secrets.clear failed', { name, error: err });
      throw new IpcHandlerError('The secret could not be cleared');
    }
    log?.info('secret cleared', { name });
    return { name, configured: secrets.has(name) };
  };
}
