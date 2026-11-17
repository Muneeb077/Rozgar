/**
 * Tester A final-retest e2e seams (bundled by `tests/e2e/m2-testerA-final.spec.ts`, loaded via
 * `ROZGAR_E2E_SEAMS`). The M2-5 flow seams (fixture sources, fake Google, scripted MockProvider,
 * Rozgar browser routed to the local mock ATS) with one change: the confirmation-watch timings are a
 * mutable object on `globalThis.__confirmation`. The apply service spreads it at every watch, so the
 * spec can shorten the "Did you submit?" timeout for one fill.
 */
import type { E2eSeams } from '../../../../src/main/applications/e2e-seams';
import { createSeams as flowSeams } from '../e2e-seams';

export function createSeams(): E2eSeams {
  const base = flowSeams();
  const confirmation: { pollMs: number; timeoutMs: number } = { pollMs: 200, timeoutMs: 4 * 60 * 60 * 1000 };
  (globalThis as Record<string, unknown>)['__confirmation'] = confirmation;
  return { ...base, confirmation };
}
