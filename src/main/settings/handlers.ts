import type { SettingsView } from '../../shared/contracts/settings';
import { IpcHandlerError, type IpcHandlers } from '../ipc/router';
import type { Logger } from '../log/logger';
import type { SecretsWriter } from '../secrets/store';
import type { SettingsStore } from './store';

export interface SettingsHandlerDeps {
  settings: SettingsStore;
  /** Presence only (`configured()`); handlers never see a secret value. */
  secrets: Pick<SecretsWriter, 'configured'>;
  /** Gmail connection status; the Gmail module (later milestone) supplies it. */
  gmailStatus?: () => SettingsView['status']['gmail'];
  log?: Logger;
}

/** Registers `settings.get` and `settings.set` into the router's handler map. */
export function registerSettingsHandlers(handlers: IpcHandlers, deps: SettingsHandlerDeps): void {
  const gmailStatus = deps.gmailStatus ?? (() => ({ connected: false, email: null }));

  handlers['settings.get'] = () => ({
    settings: deps.settings.get(),
    status: { secretsConfigured: deps.secrets.configured(), gmail: gmailStatus() },
  });

  handlers['settings.set'] = (patch) => {
    try {
      return deps.settings.set(patch);
    } catch (err) {
      deps.log?.warn('settings.set failed', { error: err, sections: Object.keys(patch) });
      throw new IpcHandlerError('Settings could not be saved');
    }
  };
}
