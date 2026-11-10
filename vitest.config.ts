import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/security/**/*.test.ts'],
    environment: 'node',
    // Unit tests must never reach the network; adapters get fake HttpClients.
    restoreMocks: true,
  },
});
