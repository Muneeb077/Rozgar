/**
 * Tester A e2e seams (bundled by `tests/e2e/m2-testerA-flow.spec.ts`, loaded via `ROZGAR_E2E_SEAMS`).
 * The M2-5 flow seams (fixture sources, fake Google, scripted MockProvider, Rozgar browser routed to
 * the local mock ATS) plus one switch: while `globalThis.__hangTailor` is true, every `tailor` AI call
 * waits forever, so the spec can kill the app in the middle of a prepare.
 */
import type { E2eSeams } from '../../../../src/main/applications/e2e-seams';
import type { LlmProvider } from '../../../../src/shared/contracts/llm';
import { createSeams as flowSeams } from '../e2e-seams';

export function createSeams(): E2eSeams {
  const base = flowSeams();
  const mock = base.llmProviders!.mock!;
  const g = globalThis as Record<string, unknown>;
  g['__hangTailor'] = false;
  g['__tailorCalls'] = 0;
  const gated: LlmProvider = {
    id: 'mock',
    async complete(req) {
      if (req.task === 'tailor') {
        g['__tailorCalls'] = (g['__tailorCalls'] as number) + 1;
        if (g['__hangTailor']) await new Promise<never>(() => undefined);
      }
      return mock.complete(req);
    },
  };
  return { ...base, llmProviders: { mock: gated } };
}
