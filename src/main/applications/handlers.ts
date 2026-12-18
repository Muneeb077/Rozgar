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
 * Registers `applications.prepare/prepareStatus/cancelPrepare/get/openArtifact/saveDraft/approve/fill/markApplied/list/pendingConfirmations/
 * dismissConfirmation/delete`. `fill` reserves the daily soft cap / company cooldown slot (SECURITY §4.6,
 * B2-A03) synchronously before the apply orchestrator (M2-3) runs, releases it when the fill ends,
 * and returns the application as stored afterwards.
 */
export function registerApplicationHandlers(handlers: IpcHandlers, { applications, apply }: ApplicationHandlerDeps): void {
  handlers['applications.prepare'] = ({ jobId }) => applications.prepare(jobId);
  // M3-0c: prepare progress (polled) and cancel; a cancelled prepare stores nothing.
  handlers['applications.prepareStatus'] = ({ jobId }) => applications.prepareStatus(jobId);
  handlers['applications.cancelPrepare'] = ({ jobId }) => ({ ok: true as const, cancelled: applications.cancelPrepare(jobId) });
  handlers['applications.get'] = ({ applicationId }) => applications.get(applicationId);
  // B3-A07: open the generated resume / cover-letter PDF in the OS viewer (checked in main).
  handlers['applications.openArtifact'] = ({ applicationId, kind }) => applications.openArtifact(applicationId, kind);
  handlers['applications.saveDraft'] = ({ applicationId, edits }) => applications.saveDraft(applicationId, edits);
  // Approval gate (M3-0b): the user approved this revision; fill/draft check it in main.
  handlers['applications.approve'] = ({ applicationId, revision }) => {
    const app = applications.approve(applicationId, revision);
    return { ok: true as const, approvedRevision: app.approvedRevision ?? revision };
  };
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
  // Deleting an unsubmitted application (draft, answers, generated files); refused once submitted.
  handlers['applications.delete'] = ({ applicationId }) => {
    applications.remove(applicationId);
    return { ok: true as const };
  };
  // "Did you submit?" (B2-07): polled by the renderer; "yes" = markApplied, "no" = dismissConfirmation.
  handlers['applications.pendingConfirmations'] = () => applications.pendingConfirmations().slice(-MAX_PENDING_CONFIRMATIONS);
  handlers['applications.dismissConfirmation'] = ({ applicationId }) => {
    applications.dismissConfirmation(applicationId);
    return { ok: true as const };
  };
}
