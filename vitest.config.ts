import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // drizzle-orm/better-sqlite3 imports `better-sqlite3`; Rozgar ships the SQLCipher build instead
    // (docs/loop/M1/NOTES-security-core.md). Same alias as electron.vite.config.ts.
    alias: { 'better-sqlite3': 'better-sqlite3-multiple-ciphers' },
  },
  test: {
    // Renderer tests (*.test.tsx, M3-1) run in jsdom via a `// @vitest-environment jsdom` docblock.
    include: ['tests/unit/**/*.test.ts', 'tests/unit/**/*.test.tsx', 'tests/integration/**/*.test.ts', 'tests/security/**/*.test.ts'],
    environment: 'node',
    // Unit tests must never reach the network; adapters get fake HttpClients.
    restoreMocks: true,
    // Let Vite (and so the alias above) process the drizzle driver file instead of Node.
    server: { deps: { inline: [/drizzle-orm[\\/]better-sqlite3/] } },
  },
});
