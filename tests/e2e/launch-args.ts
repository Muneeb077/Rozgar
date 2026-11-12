/**
 * Chromium's mock keychain for unpackaged e2e runs: `safeStorage` (which wraps the DB key and
 * secrets, M1-1) then uses an in-memory key instead of the user's real login keychain, so tests
 * never touch it. Each run uses a throwaway `--user-data-dir`, so nothing persists. A packaged build
 * refuses to start with this switch (src/main/index.ts).
 */
export const MOCK_KEYCHAIN = '--use-mock-keychain';
