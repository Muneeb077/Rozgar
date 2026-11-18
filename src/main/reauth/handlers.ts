/**
 * Puts the ReauthGate in front of the sensitive IPC channels (M2-4):
 *
 * - `secrets.set` when that secret is already stored (replacing a key). Saving a key for the first
 *   time is not gated (decision 2026-11-11: replace/remove are the sensitive changes).
 * - `secrets.clear` when that secret is stored (clearing an absent key changes nothing).
 * - `gmail.connect`, `gmail.disconnect`, `data.wipe`: always.
 * - `data.export`: always (B3-B05, user decision 2026-11-17): the zip holds the decrypted self-ID,
 *   salary and sponsorship fields. The prompt comes before the save dialog; a cancel writes nothing.
 * - `settings.set` when the patch turns `ai.localOnly` off or moves a task to a cloud provider
 *   (`patchEnablesCloudAi`): resume and job text would start leaving the machine.
 *
 * `secrets.set` / `secrets.clear` calls for one secret name run one at a time (check, prompt and
 * write as a unit), so two racing "first-time" saves cannot both skip the prompt: the second one
 * sees the key the first one stored and is a replacement.
 *
 * Like `gateHandlers` (db/wipe.ts) this returns a *view*: handlers are looked up per call, so modules
 * may register after the view is made. Wiring (M2-5):
 * `createIpcRouter({ handlers: gateHandlers(reauthHandlers(handlers, gate, deps), wipeGate) })`.
 */
import { IPC_CHANNEL_NAMES, type IpcChannelName } from '../../shared/contracts/ipc-channels';
import type { SecretName, Settings, SettingsPatch } from '../../shared/contracts/settings';
import type { HandlerContext, IpcHandlers } from '../ipc/router';
import { patchEnablesCloudAi } from '../settings/sensitive';
import type { ReauthAction, ReauthGate } from './gate';

type Sender = HandlerContext['event']['sender'];

export interface ReauthHandlerDeps {
  /** Presence of a stored secret (never its value). */
  secretConfigured(name: SecretName): boolean;
  /**
   * The stored settings (`SettingsStore.get`), to tell a change from a re-save. Without it (or when it
   * throws) every `settings.set` that leaves cloud AI enabled asks for re-auth.
   */
  currentSettings?: () => Settings;
}

function currentAi(deps: ReauthHandlerDeps): Settings['ai'] | null {
  try {
    return deps.currentSettings?.().ai ?? null;
  } catch {
    return null;
  }
}

/** The action a call needs, or null when the call is not gated. */
export function reauthActionFor(channel: IpcChannelName, input: unknown, deps: ReauthHandlerDeps): ReauthAction | null {
  switch (channel) {
    case 'secrets.set':
      return deps.secretConfigured((input as { name: SecretName }).name) ? 'secrets.replace' : null;
    case 'secrets.clear':
      return deps.secretConfigured((input as { name: SecretName }).name) ? 'secrets.clear' : null;
    case 'settings.set':
      return patchEnablesCloudAi(currentAi(deps), input as SettingsPatch) ? 'settings.cloudAi' : null;
    case 'gmail.connect':
    case 'gmail.disconnect':
    case 'data.wipe':
    case 'data.export':
      return channel;
    default:
      return null;
  }
}

/** Channels that may require reauth (for tests and docs). */
export const REAUTH_GATED_CHANNELS: readonly IpcChannelName[] = [
  'secrets.set',
  'secrets.clear',
  'gmail.connect',
  'gmail.disconnect',
  'data.wipe',
  'data.export',
  'settings.set',
];

export function reauthHandlers(handlers: IpcHandlers, gate: ReauthGate<Sender>, deps: ReauthHandlerDeps): IpcHandlers {
  const view: Record<string, unknown> = {};
  const wrapped = new Map<unknown, unknown>();
  /** Per secret name: the last queued `secrets.set` / `secrets.clear` (settled promise). */
  const secretQueue = new Map<string, Promise<void>>();

  function serialized<T>(key: string, run: () => Promise<T>): Promise<T> {
    const result = (secretQueue.get(key) ?? Promise.resolve()).then(run);
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    secretQueue.set(key, settled);
    void settled.then(() => {
      if (secretQueue.get(key) === settled) secretQueue.delete(key);
    });
    return result;
  }

  for (const name of IPC_CHANNEL_NAMES) {
    Object.defineProperty(view, name, {
      enumerable: true,
      get: () => {
        const inner = handlers[name] as ((input: unknown, ctx: HandlerContext) => unknown) | undefined;
        if (inner === undefined || !REAUTH_GATED_CHANNELS.includes(name)) return inner;
        let fn = wrapped.get(inner);
        if (fn === undefined) {
          const gated = async (input: unknown, ctx: HandlerContext) => {
            const action = reauthActionFor(name, input, deps);
            if (action !== null) await gate.require(action, ctx.event.sender);
            return inner(input, ctx);
          };
          fn =
            name === 'secrets.set' || name === 'secrets.clear'
              ? (input: unknown, ctx: HandlerContext) => serialized(String((input as { name?: unknown } | null)?.name), () => gated(input, ctx))
              : gated;
          wrapped.set(inner, fn);
        }
        return fn;
      },
    });
  }
  return view;
}
