/// <reference types="vite/client" />
import type { RozgarApi } from '../../shared/contracts/ipc';

declare global {
  interface Window {
    /** Typed bridge exposed by the preload (src/preload/index.ts). */
    readonly rozgar: RozgarApi;
  }
}

export {};
