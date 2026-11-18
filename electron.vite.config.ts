import { cpSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import type { Plugin } from 'vite';
import { buildCsp } from './src/main/security';

const CSP_PLACEHOLDER = '%ROZGAR_CSP%';

/** Writes the renderer CSP into index.html: strict in builds, dev-server-aware in `npm run dev`. */
function rendererCsp(): Plugin {
  return {
    name: 'rozgar:renderer-csp',
    transformIndexHtml: {
      order: 'pre',
      handler(html, ctx) {
        const devUrl = ctx.server?.resolvedUrls?.local[0];
        const csp = buildCsp(devUrl ? { devServerOrigin: new URL(devUrl).origin } : {});
        if (!html.includes(CSP_PLACEHOLDER)) {
          throw new Error('index.html is missing the CSP placeholder');
        }
        return html.replaceAll(CSP_PLACEHOLDER, csp);
      },
    },
  };
}

/**
 * Copies the Drizzle migrations next to the main bundle (`out/main/migrations`), where
 * `src/main/db/client.ts` applies them on startup. Snapshots are only needed by drizzle-kit.
 */
function copyMigrations(): Plugin {
  // The main bundle's directory (`out/main`, or `<--outDir>/main` for the M4-4 test-only bundle).
  let mainOut = resolve(import.meta.dirname, 'out/main');
  return {
    name: 'rozgar:copy-migrations',
    apply: 'build',
    configResolved(config) {
      mainOut = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      cpSync(resolve(import.meta.dirname, 'src/main/db/migrations'), resolve(mainOut, 'migrations'), {
        recursive: true,
        filter: (src) => !src.endsWith('_snapshot.json'),
      });
    },
  };
}

/**
 * B4-B01: modes whose main bundle keeps the e2e-only code (`__ROZGAR_E2E__`, src/main/e2e-build.d.ts):
 * `npm run dev` (development) and `electron-vite build --mode e2e` (`npm run test:e2e` and the
 * M4-4 test-only build). `npm run build` (production, what `dist:mac` ships) compiles it out.
 */
const E2E_MODES = new Set(['development', 'e2e']);

export default defineConfig(({ mode }) => ({
  main: {
    plugins: [copyMigrations()],
    define: { __ROZGAR_E2E__: JSON.stringify(E2E_MODES.has(mode)) },
    resolve: {
      // drizzle-orm/better-sqlite3 imports `better-sqlite3`; Rozgar ships the SQLCipher build under its
      // own name (docs/loop/M1/NOTES-security-core.md). Same alias as vitest.config.ts.
      alias: { 'better-sqlite3': 'better-sqlite3-multiple-ciphers' },
    },
    build: {
      // drizzle-orm is bundled so the alias above applies to its driver; the native SQLCipher module
      // stays external (loaded from node_modules, unpacked from the asar).
      externalizeDeps: { exclude: ['drizzle-orm'] },
      rolldownOptions: {
        input: {
          index: resolve(import.meta.dirname, 'src/main/index.ts'),
          // ExcelJS runs only in this worker (B1-B06); excel-host.ts resolves out/main/tracker-worker.js.
          'tracker-worker': resolve(import.meta.dirname, 'src/main/tracker/worker.ts'),
          // pdf.js text extraction runs only in this worker thread (B1-02); pdf-host.ts resolves out/main/pdf-worker.js.
          'pdf-worker': resolve(import.meta.dirname, 'src/main/resume/pdf-worker.ts'),
        },
      },
    },
  },
  preload: {
    build: {
      // Sandboxed preloads must be a single CommonJS file that only requires `electron`.
      externalizeDeps: false,
      rolldownOptions: {
        input: { index: resolve(import.meta.dirname, 'src/preload/index.ts') },
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: resolve(import.meta.dirname, 'src/renderer'),
    plugins: [rendererCsp()],
    build: {
      rolldownOptions: {
        input: { index: resolve(import.meta.dirname, 'src/renderer/index.html') },
      },
    },
  },
}));
