import { SECRET_NAMES, type SettingsView } from '../../shared/contracts/settings';
import { IpcHandlerError, type IpcHandlers } from '../ipc/router';
import type { Logger } from '../log/logger';
import type { SecretsWriter } from '../secrets/store';
import type { SettingsStore } from './store';

export interface SettingsHandlerDeps {
  /** `setOnboardingFinished` is not used here (B4-01: only `app.finishSetup` sets it). */
  settings: Omit<SettingsStore, 'setOnboardingFinished'>;
  /** Presence only (`configured()`); handlers never see a secret value. */
  secrets: Pick<SecretsWriter, 'configured'>;
  /** Gmail connection status; the Gmail module (later milestone) supplies it. */
  gmailStatus?: () => SettingsView['status']['gmail'];
  /** M4-1 (B3-05): when each key was last used (`SecretsStore.lastUsed`); never anything about a value. */
  secretsLastUsed?: () => SettingsView['status']['secretsLastUsed'];
  /** M4-1 (B3-06): the tracker sync's status (`TrackerSync.lastSyncedAt`). */
  trackerStatus?: () => SettingsView['status']['tracker'];
  log?: Logger;
}

/** Registers `settings.get` and `settings.set` into the router's handler map. */
export function registerSettingsHandlers(handlers: IpcHandlers, deps: SettingsHandlerDeps): void {
  const gmailStatus = deps.gmailStatus ?? (() => ({ connected: false, email: null }));
  const neverUsed = (): SettingsView['status']['secretsLastUsed'] =>
    Object.fromEntries(SECRET_NAMES.map((n) => [n, null])) as SettingsView['status']['secretsLastUsed'];
  const secretsLastUsed = deps.secretsLastUsed ?? neverUsed;
  const trackerStatus = deps.trackerStatus ?? (() => ({ lastSyncedAt: null }));

  handlers['settings.get'] = () => ({
    settings: deps.settings.get(),
    status: { secretsConfigured: deps.secrets.configured(), gmail: gmailStatus(), secretsLastUsed: secretsLastUsed(), tracker: trackerStatus() },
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
