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

export default defineConfig({
  main: {
    build: {
      rolldownOptions: {
        input: { index: resolve(import.meta.dirname, 'src/main/index.ts') },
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
});
