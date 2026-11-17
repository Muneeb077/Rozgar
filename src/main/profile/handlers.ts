import { IpcHandlerError, type IpcHandlers } from '../ipc/router';
import type { Logger } from '../log/logger';
import { ProfileValidationError, type ProfileStore } from './store';

export interface ProfileHandlerDeps {
  profile: ProfileStore;
  log?: Logger;
}

/** Registers `profile.get` / `profile.set`. Values are never logged. */
export function registerProfileHandlers(handlers: IpcHandlers, { profile, log }: ProfileHandlerDeps): void {
  handlers['profile.get'] = () => profile.get();
  handlers['profile.set'] = (patch) => {
    try {
      return profile.set(patch);
    } catch (err) {
      if (err instanceof ProfileValidationError) throw new IpcHandlerError(err.message);
      log?.warn('profile.set failed', { error: err instanceof Error ? err.name : 'unknown', fields: Object.keys(patch).join(',') });
      throw new IpcHandlerError('The profile could not be saved');
    }
  };
}
