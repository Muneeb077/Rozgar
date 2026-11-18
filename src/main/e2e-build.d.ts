/**
 * B4-B01: build-time flag, replaced by electron-vite's `define` (electron.vite.config.ts). `true` only
 * in the dev bundle (`npm run dev`) and the e2e bundle (`electron-vite build --mode e2e`, run by `npm run test:e2e`
 * and by the M4-4 test-only build); `false` in the production bundle (`npm run build`, shipped by
 * `npm run dist:mac`). Every e2e-only code path (the seams loader, the unpackaged switch / env / dev
 * server / DevTools branches) is behind it, so the production bundle does not contain them at all:
 * renaming the shipped executable (which flips `app.isPackaged`) turns nothing back on.
 */
declare const __ROZGAR_E2E__: boolean;
