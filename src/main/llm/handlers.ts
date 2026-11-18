/**
 * IPC handlers for `ai.usage`, `ai.previewRequest` and `ai.ollamaStatus` (M3-5). Wired into the app in M3.
 */
import type { AiPreviewRequestInput, LlmRequest } from '../../shared/contracts/llm';
import { IpcHandlerError, type IpcHandlers } from '../ipc/router';
import type { Logger } from '../log/logger';
import { isLlmError } from './errors';
import type { LlmGateway } from './gateway';
import type { LlmUsageStore } from './usage-store';

export interface LlmHandlerDeps {
  gateway: Pick<LlmGateway, 'previewRequest'> & Partial<Pick<LlmGateway, 'ollamaStatus'>>;
  usage: Pick<LlmUsageStore, 'report'>;
  /**
   * Builds the request a task would send for a prepared application (M2 owns the prompts). Until it
   * exists, `ai.previewRequest` reports that previews are unavailable.
   */
  buildRequest?: (input: AiPreviewRequestInput) => Promise<LlmRequest<unknown>>;
  log?: Logger;
}

export function registerLlmHandlers(handlers: IpcHandlers, deps: LlmHandlerDeps): void {
  handlers['ai.usage'] = (range) => {
    try {
      return deps.usage.report(range);
    } catch (err) {
      deps.log?.warn('ai.usage failed', { error: err });
      throw new IpcHandlerError('AI usage could not be loaded');
    }
  };

  // M3-5: never an error; "not reachable" is a status, not a failure.
  handlers['ai.ollamaStatus'] = async () => {
    if (!deps.gateway.ollamaStatus) return { reachable: false, models: [] };
    try {
      return await deps.gateway.ollamaStatus();
    } catch {
      return { reachable: false, models: [] };
    }
  };

  handlers['ai.previewRequest'] = async (input) => {
    if (!deps.buildRequest) throw new IpcHandlerError('AI request previews are not available yet');
    try {
      return await deps.gateway.previewRequest(await deps.buildRequest(input));
    } catch (err) {
      if (isLlmError(err)) throw new IpcHandlerError(err.message);
      deps.log?.warn('ai.previewRequest failed', { error: err, task: input.task });
      throw new IpcHandlerError('The AI request preview could not be built');
    }
  };
}
