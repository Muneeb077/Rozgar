import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  // One Electron instance at a time (the app holds a single-instance lock).
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env['CI'],
  retries: 0,
  timeout: 60_000,
  reporter: [['list']],
  outputDir: './test-results',
});
