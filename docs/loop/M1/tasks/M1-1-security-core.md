# M1-1 — Security core (builder card)

**Spec:** SECURITY.md §4.1, §4.2, §4.4 (fuses), §4.9, §4.11, §4.12 (wipe only the parts that exist now); SYSTEM_DESIGN §2 "Data stores".

## Goal
Encrypted local storage, keychain-backed secrets, settings persistence, the hardened HTTP client every module will use, a redacting logger, and Electron fuses.

## Files owned
`src/main/db/**` (except `schema.ts` — frozen; you may add `migrations/`, `client.ts`, `repos/`), `src/main/secrets/**`, `src/main/settings/**`, `src/main/net/**`, `src/main/log/**`, `src/main/paths.ts`, `src/main/index.ts` (wiring only), `electron-builder.yml`, build hooks under `build/`, `package.json` (deps/scripts), matching tests.

## Deliverables
1. **Encrypted DB** — `better-sqlite3-multiple-ciphers` + `drizzle-orm/better-sqlite3`. Random 256-bit key on first run, wrapped with an injectable `KeyWrapper` (prod = Electron `safeStorage`), stored as `db.key.enc` in userData. Drizzle migrations generated from the frozen schema, committed under `src/main/db/migrations/`, applied on startup. `PRAGMA foreign_keys=ON`, WAL. Opening the DB file without the key must fail (test it).
   - **Native module ABI:** Vitest runs in Node; the app runs in Electron. Solve it so both `npm run check` and the packaged app work (e.g. run DB tests under Electron-as-Node, or rebuild per target via `@electron/rebuild`/`electron-builder install-app-deps` in scripts). Document the choice in `docs/loop/M1/NOTES-security-core.md`.
2. **Field encryption** — AES-256-GCM helper with a second wrapped key, for `PROFILE.value_encrypted` (SECURITY §4.1).
3. **Secrets store** — `SecretName` values encrypted with `safeStorage`, stored in userData `secrets.enc.json`; API `set`, `clear`, `has`, and an internal `getForUse(name)` that is **not** reachable from IPC. Implement IPC handlers `secrets.set`, `secrets.clear`.
4. **Settings** — persisted in the `app_setting` table; IPC handlers `settings.get` (with `secretsConfigured` booleans) and `settings.set` (patch semantics exactly as the contract schemas define).
5. **HttpClient** (`src/main/net/http.ts`) implementing the frozen `HttpClient` contract: https only, host allowlist (SYSTEM_DESIGN §5.2, configurable additions e.g. portfolio host), resolve DNS and reject non-public resolved IPs with `isPublicHostname` (DNS-rebinding safe: connect to the checked IP), timeouts, response size cap, redirect limit with every hop re-checked, `AbortSignal`, lower-cased headers, generic `User-Agent: Rozgar/<version>`. Also a per-host token-bucket rate limiter + retry/backoff helper (honouring `Retry-After`) exported for adapters.
6. **Ollama exception:** an `http://127.0.0.1:<port>` client path that only accepts loopback, for the LLM gateway.
7. **Redacting logger** — rotating files in userData/logs (5 × 5 MB), masks emails, phone numbers, API-key/token shapes, and URLs containing keys (Jooble path keys). No logging of job descriptions/resume text unless debug mode.
8. **File permissions** — userData subdirs 0700 / files 0600 on POSIX; documented no-op on Windows.
9. **Electron fuses** via `@electron/fuses` in an electron-builder `afterPack` hook: `RunAsNode` off, `EnableNodeOptionsEnvironmentVariable` off, `EnableNodeCliInspectArguments` off, `EnableEmbeddedAsarIntegrityValidation` on, `OnlyLoadAppFromAsar` on, `EnableCookieEncryption` on. Keep `tests/e2e/packaged.spec.ts` meaningful (it may need to skip checks a fused build forbids — document).
10. **Wiring** in `src/main/index.ts`: open DB → run migrations → register secrets/settings handlers. Startup failure shows a clear error, never a crash loop.

## Acceptance criteria
- Unit/security tests for every item above (fake `KeyWrapper`, fake DNS resolver, local HTTPS test server or injected transport).
- DB file is unreadable without the key; wrong key fails cleanly.
- `secrets.get` does not exist; secrets never appear in logs, settings output, or error messages (test with a canary secret).
- HttpClient rejects: http, non-allowlisted host, private resolved IP, redirect to private IP, oversize body, timeout.
- Packaged `--mac dir` build (output to a path without `&`) starts, opens the DB, and fuses are verifiably set (`npx @electron/fuses read --app <path>`).
- All three suites green.

## Out of scope
Job/company repositories beyond what settings needs (M2), export/wipe UI (M4), code signing.
