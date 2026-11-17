/**
 * Test seams for the end-to-end flow specs (`tests/e2e/flow*.spec.ts`), types only plus the loader.
 *
 * **Unpackaged runs only.** `src/main/index.ts` loads a seams module when — and only when — the app is
 * not packaged and `ROZGAR_E2E_SEAMS` names a file. A packaged build never reads the variable. An
 * unpackaged build already runs arbitrary local code (it is started with `electron <dir>`), so this
 * adds no capability there. The seams replace what a test may not touch for real: the internet (job
 * boards, Google), the AI provider, and where the Rozgar browser connects.
 */
import { pathToFileURL } from 'node:url';
import type { LlmProvider, LlmProviderId } from '../../shared/contracts/llm';
import type { LaunchPersistent } from '../apply/browser';
import type { RozgarHttpClient } from '../net';

export interface E2eSeams {
  /** Replaces `core.http` for every service (fixture sources, fake Google). */
  http?: RozgarHttpClient;
  /** Gateway provider overrides (e.g. a scripted `MockProvider` for `mock`). */
  llmProviders?: Partial<Record<LlmProviderId, LlmProvider>>;
  /** Wraps the Rozgar browser launcher (headless, routes to a local mock ATS). */
  wrapBrowserLaunch?: (launch: LaunchPersistent) => LaunchPersistent;
  /** Apply confirmation watcher timings. */
  confirmation?: { pollMs?: number; timeoutMs?: number };
  /** Called once with the wired services, so a spec can drive or inspect them through `app.evaluate`. */
  ready?(services: Record<string, unknown>): void;
}

export interface E2eSeamsModule {
  createSeams(ctx: { userData: string }): E2eSeams | Promise<E2eSeams>;
}

export const E2E_SEAMS_ENV = 'ROZGAR_E2E_SEAMS';

/** The seams for this run, or null. `packaged` must be `app.isPackaged`. */
export async function loadE2eSeams(packaged: boolean, env: NodeJS.ProcessEnv, userData: string): Promise<E2eSeams | null> {
  if (packaged) return null;
  const file = env[E2E_SEAMS_ENV];
  if (!file) return null;
  const mod = (await import(pathToFileURL(file).href)) as E2eSeamsModule;
  return mod.createSeams({ userData });
}
