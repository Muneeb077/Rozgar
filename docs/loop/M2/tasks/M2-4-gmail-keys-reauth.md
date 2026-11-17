# M2-4 — Gmail drafts, key connection tests, re-auth gate (builder card)

**Spec:** SYSTEM_DESIGN §3.3; SECURITY §4.2, §4.7; decision 2026-11-11 (each user on own OS account; Touch ID/password before sensitive changes).

## Deliverables
1. **Gmail OAuth** for installed apps: system browser, PKCE, loopback redirect `127.0.0.1:<random port>`, state check, scope `gmail.compose` only; refresh token in secrets (keychain), access token in memory; `gmail.connect/disconnect/status` (+ revoke on disconnect). Client ID/secret come from settings/secrets (the user creates their own Google Cloud desktop OAuth client). Note the 7-day refresh-token expiry for apps in "Testing" status → status shows "reconnect needed".
2. **Drafts only:** `createDraft({ to, subject, body, attachment })` via `users.drafts.create` (multipart MIME, attachment = the application's generated PDF). Lint rule + test that fails if `messages.send` or `drafts.send` appears anywhere in `src/`.
3. **Connection tests** `secrets.test({ name })`: one cheap, read-only call per service (Anthropic: token count or models list; Adzuna: 1-result search; Jooble: 1-result search; GitHub: `/rate_limit`), through `core.http`; result never contains the key; rate-limited (≤ 1 per service per 10 s).
4. **ReauthGate:** macOS `systemPreferences.promptTouchID(reason)` when available; when not (no Touch ID, or Windows), fall back to the strongest available OS prompt you can implement without native modules, else a native confirm dialog — document exactly what each platform gets. Gate `secrets.set`/`secrets.clear`, `gmail.connect`/`disconnect`, `data.wipe`. Grace window ≤ 60 s after a successful prompt. Injectable for tests.
5. `docs/setup/GMAIL.md` — step-by-step for the user to create the Google Cloud project, OAuth consent screen (Testing, add self as test user), Desktop OAuth client, and paste the ID/secret into Rozgar.

## Contract changes (pre-approved)
`secrets.test`, `gmail.status` per `docs/loop/M2/tasks/README.md`.

## Acceptance
- OAuth flow tested against a local fake Google (authorization + token + revoke endpoints); PKCE/state/redirect-port attacks rejected.
- MIME builder tests (headers injection via subject/to rejected, attachment encoding).
- Reauth gate e2e with a stubbed prompt (success, cancel, no window).

**Files owned:** `src/main/{gmail,reauth,keytest}/**`, `src/shared/contracts/{ipc.ts,ipc-channels.ts}` (the pre-approved entries only), `docs/setup/GMAIL.md`, eslint rule, tests.
