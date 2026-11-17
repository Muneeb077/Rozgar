import type { IpcHandlers } from '../ipc/router';
import type { ApplyService } from '../apply/service';
import type { ApplicationService } from './service';

export interface ApplicationHandlerDeps {
  applications: ApplicationService;
  apply: Pick<ApplyService, 'fill'>;
}

/** Most entries `applications.pendingConfirmations` returns (newest kept). */
export const MAX_PENDING_CONFIRMATIONS = 500;

/**
 * Registers `applications.prepare/get/saveDraft/fill/markApplied/list/pendingConfirmations/
 * dismissConfirmation`. `fill` reserves the daily soft cap / company cooldown slot (SECURITY §4.6,
 * B2-A03) synchronously before the apply orchestrator (M2-3) runs, releases it when the fill ends,
 * and returns the application as stored afterwards.
 */
export function registerApplicationHandlers(handlers: IpcHandlers, { applications, apply }: ApplicationHandlerDeps): void {
  handlers['applications.prepare'] = ({ jobId }) => applications.prepare(jobId);
  handlers['applications.get'] = ({ applicationId }) => applications.get(applicationId);
  handlers['applications.saveDraft'] = ({ applicationId, edits }) => applications.saveDraft(applicationId, edits);
  handlers['applications.fill'] = async ({ jobId }) => {
    const release = applications.reserveFill(jobId);
    try {
      return applications.afterFill(await apply.fill(jobId));
    } finally {
      // An automated action is in the DB by now (`filled_at`); a fill that failed before acting frees its slot.
      release();
    }
  };
  handlers['applications.markApplied'] = ({ id }) => applications.markApplied(id);
  handlers['applications.list'] = (input) => applications.list(input?.statuses);
  // "Did you submit?" (B2-07): polled by the renderer; "yes" = markApplied, "no" = dismissConfirmation.
  handlers['applications.pendingConfirmations'] = () => applications.pendingConfirmations().slice(-MAX_PENDING_CONFIRMATIONS);
  handlers['applications.dismissConfirmation'] = ({ applicationId }) => {
    applications.dismissConfirmation(applicationId);
    return { ok: true as const };
  };
}
