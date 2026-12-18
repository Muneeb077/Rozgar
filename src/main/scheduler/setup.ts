/**
 * B4-01 (M4-4): "setup finished" for the scheduler gate (B3-A04).
 *
 * The first-run setup's "Finish setup" calls `app.finishSetup`, which records
 * `settings.onboarding.finishedAt` once. Scheduled and catch-up runs start only when the master
 * resume is imported (a run has nothing to score against without it) **and** the setup is finished.
 * Profiles that finished the setup before M4 have no `finishedAt`; for them the M3 proxy still counts:
 * a first search was started ("Find your first jobs" / "Find jobs now").
 */
import type { IpcHandlers } from '../ipc/router';
import type { Logger } from '../log/logger';
import type { Settings } from '../../shared/contracts';

export interface SetupGateDeps {
  settings: { get(): Settings };
  hasMasterResume(): boolean;
  /** The M3 proxy (fallback): when the last discovery run started, or null if none ever did. */
  lastDiscoveryStartedAt(): string | null;
}

/** The scheduler's `ready` gate. */
export function setupFinishedGate(deps: SetupGateDeps): () => boolean {
  return () => deps.hasMasterResume() && (deps.settings.get().onboarding.finishedAt !== null || deps.lastDiscoveryStartedAt() !== null);
}

export interface SetupHandlerDeps {
  settings: { get(): Settings; setOnboardingFinished(finishedAt: string): Settings };
  now?: () => Date;
  log?: Logger;
}

// --- M5-3: careers-page watcher -----------------------------------------------------------------

/**
 * The careers-page watcher's scheduler gate: the same first-run rule as discovery (B3-A04), so no
 * scheduled or catch-up page check runs before the setup is finished. `watchlist.checkNow` still
 * runs on request.
 */
export function watcherSetupGate(deps: SetupGateDeps): () => boolean {
  return setupFinishedGate(deps);
}
// --- end M5-3 ------------------------------------------------------------------------------------

/** `app.finishSetup`: records the first finish; later calls keep that time. */
export function registerSetupHandlers(handlers: IpcHandlers, deps: SetupHandlerDeps): void {
  const now = deps.now ?? (() => new Date());
  handlers['app.finishSetup'] = () => {
    if (deps.settings.get().onboarding.finishedAt === null) {
      deps.settings.setOnboardingFinished(now().toISOString());
      // The scheduler re-reads its gate on its next timer (at most 15 min) or wake.
      deps.log?.info('first-run setup finished');
    }
    return { ok: true as const };
  };
}
