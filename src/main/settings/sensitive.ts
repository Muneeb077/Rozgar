/**
 * Which `settings.set` patches are sensitive enough to need OS re-auth (M2 round-1 triage, "Notes"):
 * a patch that lets resume and job text leave the machine. That is
 * - turning `ai.localOnly` off, or
 * - moving any task from a local provider (Ollama / mock) to a remote one (Claude).
 * Going the other way (more private), changing models or the Ollama address is not gated.
 */
import { LLM_TASKS } from '../../shared/contracts/llm';
import { REMOTE_LLM_PROVIDER_IDS, type Settings, type SettingsPatch } from '../../shared/contracts/settings';

const isRemote = (provider: string | undefined): boolean => (REMOTE_LLM_PROVIDER_IDS as readonly string[]).includes(provider ?? '');

/**
 * True when applying `patch` on top of `current` widens what may be sent to a cloud AI. `current`
 * null (the caller could not read the stored settings) is treated as the most private state, so the
 * answer errs towards asking.
 */
export function patchEnablesCloudAi(current: Settings['ai'] | null, patch: SettingsPatch | null | undefined): boolean {
  const next = patch?.ai;
  if (next === undefined || next === null) return false;
  if (next.localOnly !== true && (current === null || current.localOnly)) return true;
  for (const task of LLM_TASKS) {
    if (isRemote(next.providerByTask?.[task]) && (current === null || !isRemote(current.providerByTask[task]))) return true;
  }
  return false;
}
