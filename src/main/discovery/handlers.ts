import { IpcHandlerError, type IpcHandlers } from '../ipc/router';
import type { JobRepo } from '../repos';
import type { Scheduler } from '../scheduler';
import type { DiscoveryService } from './service';

export interface DiscoveryHandlerDeps {
  discovery: Pick<DiscoveryService, 'status' | 'history'>;
  scheduler: Pick<Scheduler, 'runNow' | 'nextRunAt'>;
  jobs: Pick<JobRepo, 'list' | 'skip' | 'remove' | 'removeSkipped'>;
}

/** Registers `discovery.runNow/status/history` and `jobs.list/skip/remove/removeSkipped` into the router's handler map. */
export function registerDiscoveryHandlers(handlers: IpcHandlers, deps: DiscoveryHandlerDeps): void {
  handlers['discovery.runNow'] = () => deps.scheduler.runNow();
  handlers['discovery.status'] = () => ({ ...deps.discovery.status(), nextRunAt: deps.scheduler.nextRunAt() });
  handlers['discovery.history'] = ({ limit }) => deps.discovery.history(limit);
  handlers['jobs.list'] = (filter) => deps.jobs.list(filter);
  handlers['jobs.skip'] = ({ id }) => {
    if (!deps.jobs.skip(id)) throw new IpcHandlerError('That job no longer exists.');
    return { ok: true as const };
  };
  handlers['jobs.remove'] = ({ id }) => {
    if (!deps.jobs.remove(id)) throw new IpcHandlerError('That job no longer exists.');
    return { ok: true as const };
  };
  handlers['jobs.removeSkipped'] = () => ({ removed: deps.jobs.removeSkipped() });
}
