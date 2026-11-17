# M2-4 Gmail / key tests / re-auth — notes for M2-5 (from builder report)
1. Router: `createIpcRouter({ handlers: gateHandlers(reauthHandlers(handlers, gate, { secretConfigured: (n) => core.secrets.has(n) }), wipeGate) })`.
2. Gate: `createReauthGate({ prompt: createElectronReauthPrompter({ systemPreferences, dialog, windowFor: electronWindowFor((wc) => BrowserWindow.fromWebContents(wc)) }, { log }) })`.
3. Gmail: `createGmailService({ http: core.http, store: createGmailTokenStore(join(userData, GMAIL_TOKEN_FILE), core.keyWrapper), clientCredentials: clientCredentialsFromSecrets(core.secrets), openExternal: (u) => shell.openExternal(u), log })`; `await gmail.init()`; `registerGmailHandlers(handlers, { gmail })`; pass `gmailStatus: settingsGmailStatus(gmail)` to `registerSettingsHandlers`.
4. Key tests: `registerKeyTestHandlers(handlers, { tester: createKeyTester({ secrets: core.secrets, http: core.http, log }) })`.
5. Wipe: `await gmail.wipe()` (revoke) before `wipeLocalData`, then `gate.clearGrace()`.
6. Email channel: `gmail.createDraft({ to, subject, body, attachment })` with the generated PDF (≤ 2 MB, real PDF).
7. E2E after wiring: stub `systemPreferences.canPromptTouchID` (true) and `promptTouchID` in every spec that replaces secrets, touches Gmail or wipes — otherwise a real Touch ID / password sheet appears on the dev Mac. The skipped test in `tests/e2e/m2-4-reauth.spec.ts` activates once wired.
- Re-auth: macOS Touch ID (biometric only); no Touch ID → macOS password sheet via osascript JXA LocalAuthentication (interactive sheet untested — user smoke `scripts/smoke/reauth.mjs`); Windows Hello via powershell (untested); else native Continue/Cancel dialog. Gated: replacing/clearing existing secrets, gmail.connect/disconnect, data.wipe; 60 s grace.
- `HttpClient.postForm` added (B2-03 fixed); Google token/refresh/revoke use it. `scripts/smoke/gmail.mjs` verifies against real Google (user-only).
