import { contextBridge, ipcRenderer } from 'electron';
// Value imports come only from the dependency-free channel list so the sandboxed preload stays tiny.
import {
  IPC_CHANNEL_NAMES,
  formatIpcErrorMessage,
  type IpcResult,
} from '../shared/contracts/ipc-channels';
import type { RozgarApi } from '../shared/contracts/ipc';

/**
 * Builds `window.rozgar` from the channel allowlist: `rozgar.<namespace>.<method>(input?)`.
 * Each call sends exactly one argument and unwraps the router's `IpcResult`.
 * No raw `ipcRenderer` (or any Node/Electron object) is exposed.
 */
function buildApi(): RozgarApi {
  const api: Record<string, Record<string, (input?: unknown) => Promise<unknown>>> = {};
  for (const channel of IPC_CHANNEL_NAMES) {
    const [ns, method] = channel.split('.') as [string, string];
    const group = (api[ns] ??= {});
    group[method] = async (input?: unknown) => {
      const result = (await ipcRenderer.invoke(channel, input)) as IpcResult<unknown>;
      if (result.ok) return result.data;
      throw new Error(formatIpcErrorMessage(result.error));
    };
  }
  for (const group of Object.values(api)) Object.freeze(group);
  return Object.freeze(api) as unknown as RozgarApi;
}

contextBridge.exposeInMainWorld('rozgar', buildApi());
