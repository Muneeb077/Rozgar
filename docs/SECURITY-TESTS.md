# Rozgar — Security test traceability

Which automated test proves each row of [SECURITY.md](SECURITY.md) §5 and each §4 control, how to run it,
and its status. Kept honest by `tests/security/m4-3/traceability.test.ts` (every §5 row and §4 section
is listed here, every file named here exists). Status as of M4-3 (2026-11-17).

## How to run

| Command | What runs | Network |
|---|---|---|
| `npm run check` | typecheck, lint (incl. the no-send rule), every Vitest suite | none |
| `npm run test:security` | `tests/security/**` and `tests/integration/m4-3/**` (Vitest) | none |
| `npm run security:scan` | build, then Electronegativity on `src/` and the built `out/` (`scripts/security/electronegativity.mjs`); first run installs the pinned scanner from `security/electronegativity/package-lock.json` with `npm ci --ignore-scripts` | scan: none (under the e2e net guard; the scanner's own translation download is refused); first install: npm registry |
| `npm run security:audit` | `npm audit --omit=dev --audit-level=moderate` + bundled dev deps gate + tooling report (`scripts/security/audit.mjs`) | npm registry only (the only script that touches the network) |
| `npm run test:e2e` | build, then every Playwright spec, each through `tests/e2e/net-guard.ts` | none: refused and recorded |
| `npx playwright test tests/e2e/m4-3-at-rest.spec.ts --workers=1` | one spec (how agents run their own specs) | none |
| `npm run dist:mac && npm run release:install-test` | packaged app installed from the `.dmg` (opt-in) | detection only (`lsof`) |
| `node scripts/security/verify-action-pins.mjs` | checks the CI action SHAs against their tags (`git ls-remote`) | github.com; never run by tests |

CI (`.github/workflows/ci.yml`, GitHub Actions on macOS) runs `check`, `test:security`, `security:scan`,
`security:audit`, `build`, and `test:e2e` in a separate job, on every push / PR and weekly. Its
properties (pinned SHAs, read-only token, no secrets) are asserted by `tests/security/m4-3/ci-workflow.test.ts`.

## SECURITY.md §5 rows

| Test | Automated by | Status |
|---|---|---|
| Unit tests on the LaTeX escaper with hostile strings (`\write18`, `\input`, `%`, `}`) | `tests/unit/resume/latex-escape.test.ts`, `tests/security/resume/latex-injection.test.ts`, `tests/security/resume/compiler-hardening.test.ts`, `tests/security/m1-retestB/compiler.test.ts`, `tests/security/m1-retestB2/compiler.test.ts` | green |
| Grounding-verifier tests with injected job descriptions ("add Kubernetes", "add PhD") | `tests/security/tailoring/tailoring-hostile.test.ts`, `tests/security/m2-testerB/grounding-bypass.test.ts`, `tests/security/m2-testerB/grounding-false-rejection.test.ts`, `tests/security/tailoring/m2a-regressions.test.ts`, `tests/security/m2-exit/exit-tailoring.test.ts` | green |
| Redaction tests on LLM gateway payloads | `tests/security/llm/llm-gateway.security.test.ts`, `tests/unit/llm/redact.test.ts`, `tests/security/m1-retestB/redaction.test.ts`, `tests/security/m1-retestB2/redaction.test.ts`, `tests/security/m1-retestB2/fixer5-redaction.test.ts`, `tests/security/m2-testerB/prose-and-answers.test.ts` | green |
| Static check: no `messages.send` / `drafts.send` / submit-click in code | `tests/security/gmail/no-send.test.ts` (+ the ESLint rule in `eslint.config.js`), `tests/security/apply/no-submit.test.ts`, `tests/e2e/apply-guard.spec.ts` | green |
| IPC fuzzing with malformed payloads | `tests/security/ipc-fuzz.test.ts`, `tests/security/retestB-surface.test.ts`, `tests/security/reauth/reauth-ipc.test.ts` | green |
| Electron security scan (Electronegativity, offline) on sources and built app | `scripts/security/electronegativity.mjs` (`npm run security:scan`), allowlist `security/electronegativity-allow.json`, gate logic `tests/security/m4-3/security-scripts.test.ts`, counted entries `tests/security/m4-testerB/m4-testerB.test.ts` (B4-B02) | green: 18 findings (9 src, 9 out), all reviewed in 15 counted allowlist entries (below) |
| `npm audit` (production + bundled dependencies, reviewed allowlist with expiry) | `scripts/security/audit.mjs` (`npm run security:audit`), allowlist `security/audit-allow.json`, gate logic `tests/security/m4-3/security-scripts.test.ts`, Electron runtime gated `tests/security/m4-testerB/m4-testerB.test.ts` (B4-B03) | green: 0 production advisories, 1 bundled (allowlisted, below) |
| At rest after a full mocked flow: DB file without key, logs, Tracker.xlsx, every profile file | `tests/integration/m4-3/at-rest.test.ts` (real core + services), `tests/e2e/m4-3-at-rest.spec.ts` (real app, real Chrome, real pdflatex), Rozgar browser cleanup `tests/unit/m4-f2/browser-cleanup.test.ts` | green (B4-04 fixed: the Rozgar browser profile keeps only its preference files) |
| Export and wipe on a real temp profile | `tests/integration/m4-3/export-wipe.test.ts`, `tests/integration/m3/export-notices.test.ts`, `tests/e2e/m3-4-settings.spec.ts`, `tests/e2e/wipe.spec.ts` | green (B4-02, B4-03 fixed) |
| Electron fuses, CSP, navigation and permission handlers, e2e network guard | `tests/security/fuses.test.ts`, `tests/security/hardening.test.ts`, `tests/security/app-protocol.test.ts`, `tests/e2e/security.spec.ts`, `tests/security/m2-retestB/e2e-net-guard.test.ts`, `tests/e2e/net-guard.spec.ts` | green |

The former "Manual: open DB file without key, inspect logs, inspect Tracker.xlsx" row is the "At rest"
row above: (a) the database files are not plain SQLite, open with neither no key nor another key nor
another OS keychain, and hold none of the fixture's name / email / phone / salary / self-ID / saved
answers / API keys / OAuth tokens in UTF-8 or UTF-16; (b) the logs were written by the flow and hold
none of it; (c) `Tracker.xlsx` has exactly the seven allowed columns and none of it.

## SECURITY.md §4 controls

| Control | Tests | Status |
|---|---|---|
| 4.1 Encryption at rest | SQLCipher + wrapped key + field crypto: `tests/security/db/field-crypto.test.ts`, `tests/security/m4-f3/answer-crypto.test.ts` (screening answers field-encrypted; migration 0008 converts M3/M4 databases), `tests/security/m4-exit/sensitive-copies.test.ts`, `tests/security/m1-testerB/core-secrets-logs.test.ts`, `tests/unit/db/client.test.ts`, `tests/integration/m4-3/at-rest.test.ts`; owner-only files: `tests/unit/paths.test.ts`, `tests/integration/m4-3/at-rest.test.ts`; retention: `tests/unit/m4-1/retention.test.ts`, `tests/security/m4-1/m4-1-hardening.test.ts`; private LaTeX temp dirs: `tests/security/resume/compiler-hardening.test.ts`, `tests/security/resume/b1-06-sweep-races.test.ts`; FileVault recommendation: `tests/integration/m4-f2/disk-encryption.test.ts`, `tests/security/m4-3/traceability.test.ts` | green (B4-05, B4-X01 fixed; Windows skipped: BitLocker status needs admin) |
| 4.2 Secrets management | `tests/security/secrets/secrets.test.ts` (write-only, keychain-wrapped), `tests/security/keytest/keytest.test.ts`, `tests/security/m2-testerB/keys-scoring-discovery.test.ts`, `tests/security/reauth/reauth-ipc.test.ts`, `tests/unit/reauth/gate.test.ts`, `tests/integration/m4-3/export-wipe.test.ts` (wipe clears all) | green |
| 4.3 The tracker spreadsheet (deliberate exception) | `tests/unit/tracker/tracker.test.ts`, `tests/unit/tracker/cell-safety.test.ts`, `tests/unit/tracker/robustness.test.ts` (cloud folder), `tests/security/m1-fixer3/tracker-guard.test.ts`, `tests/security/m1-fixer3/tracker-bombs.test.ts`, `tests/integration/m4-3/at-rest.test.ts` (c), `tests/e2e/m4-3-at-rest.spec.ts` | green |
| 4.4 Electron hardening | `tests/security/hardening.test.ts`, `tests/security/fuses.test.ts`, `tests/security/app-protocol.test.ts`, `tests/security/external-links.test.ts`, `tests/security/urls-and-sender.test.ts`, `tests/security/launch-switches.test.ts`, `tests/security/m3-testerB/m3-testerB.test.ts` (renderer sinks; plain-text job descriptions), `tests/security/m4-3/traceability.test.ts` (preload surface), `tests/e2e/security.spec.ts`, `tests/e2e/packaged.spec.ts` (opt-in), `tests/e2e/m4-2-install.spec.ts` (opt-in), `npm run security:scan` | green |
| 4.5 AI / LLM safety | `tests/security/llm/llm-gateway.security.test.ts`, `tests/security/llm/repair-note.test.ts`, `tests/security/m1-retestB/llm-settings.test.ts` (local only), `tests/security/tailoring/tailoring-hostile.test.ts`, `tests/security/m2-testerB/grounding-bypass.test.ts`, `tests/security/m2-testerB/prose-and-answers.test.ts`, `tests/unit/llm/gateway.test.ts` | green |
| 4.6 Browser automation safety | `tests/security/apply/no-submit.test.ts`, `tests/unit/apply/guard.test.ts`, `tests/unit/apply/browser-privacy.test.ts` (dedicated profile), `tests/unit/apply/service.test.ts` (ATS hosts, upload gate), `tests/security/m4-3/traceability.test.ts` (filler host allowlist), `tests/integration/m2/testerA/flow-service.test.ts` (daily cap, cooldown), `tests/e2e/apply-guard.spec.ts` (never clicks Submit, CAPTCHA left to the user), `tests/e2e/m4-1-browser-hosts.spec.ts`, `tests/unit/m4-f2/browser-cleanup.test.ts` and `tests/e2e/m4-3-at-rest.spec.ts` (no site data or session files after a fill session, B4-04) | green |
| 4.7 Gmail integration | `tests/security/gmail/oauth.test.ts` (PKCE, loopback, `gmail.compose`, revoke), `tests/security/gmail/no-send.test.ts`, `tests/security/gmail/mime.test.ts`, `tests/security/m2-testerB/gmail-attacks.test.ts`, `tests/integration/m4-3/export-wipe.test.ts` (revoke on wipe, unconfirmed revoke reported) | green |
| 4.8 LaTeX and PDF processing | `tests/security/resume/latex-injection.test.ts`, `tests/security/resume/compiler-hardening.test.ts`, `tests/security/m1-retestB/compiler.test.ts`, `tests/unit/resume/pdf-host.test.ts` (worker, caps), `tests/security/ingest/hostile-input.test.ts`, `tests/security/m1-fixer3/parsers.test.ts`, `tests/security/m4-2/release.test.ts` (no bundled TeX; readiness notice) | green |
| 4.9 Network security | `tests/security/net/http-client.test.ts` (HTTPS only, host allowlist, DNS checks, User-Agent), `tests/security/net/http-post-form.test.ts`, `tests/security/net/loopback.test.ts` (Ollama 127.0.0.1), `tests/security/m1-testerB/http-client.test.ts`, `tests/security/m1-retestB/http.test.ts`, `tests/security/m4-3/traceability.test.ts` (no telemetry), `tests/security/m2-retestB/e2e-net-guard.test.ts` | green |
| 4.10 Supply chain and build integrity | `tests/security/supply-chain.test.ts` (exact pins, registry + sha512), `tests/security/m4-2/release.test.ts` (ad-hoc signature, fuses, `SHA256SUMS`), `tests/security/m1-retestB2/fixer5-packaging.test.ts`, `tests/security/m4-3/security-scripts.test.ts`, `tests/security/m4-3/ci-workflow.test.ts`, `.github/workflows/ci.yml`, `scripts/security/audit.mjs`, `scripts/security/electronegativity.mjs`, `tests/e2e/m4-2-install.spec.ts` (opt-in; `lsof` detection) | green |
| 4.11 Logging and privacy | `tests/security/log/logger.test.ts`, `tests/security/log/pii.test.ts`, `tests/security/m1-testerB/core-secrets-logs.test.ts`, `tests/integration/m4-3/at-rest.test.ts` (b), `tests/e2e/m4-3-at-rest.spec.ts`, `tests/security/m4-1/no-screen-capture.test.ts` | green |
| 4.12 Data lifecycle and user control | `tests/integration/m4-3/export-wipe.test.ts`, `tests/integration/m3/export-notices.test.ts`, `tests/security/m1-retestB/wipe.test.ts`, `tests/security/m1-retestB2/wipe-gate.test.ts`, `tests/unit/db/wipe.test.ts`, `tests/e2e/wipe.spec.ts`, `tests/e2e/m3-4-settings.spec.ts`, `tests/security/m4-3/traceability.test.ts` (self-ID defaults), `tests/security/m4-exit/sensitive-copies.test.ts` (sensitive answers only in `sensitive/answers.json`) | green (export keeps the folder's mode, B4-02; sensitive section and README, B4-03; sensitive answers, B4-X01) |

Export / wipe specifics (§4.12, M4-3, format version 3 since M4-F3): the export holds exactly
`rozgar-export.json` (keys `format`, `version`, `exportedAt`, `appVersion`, `note`, `settings`, `sensitive`,
`contentPool`, `masterResume`, `applications`, `files`), `README.txt` (what is inside, that the zip is not
encrypted, what is never in it), `sensitive/profile.json` (the decrypted Profile: every field is encrypted
at rest; `sensitive.fields` lists them), `sensitive/answers.json` (the answers to questions on sensitive
Profile topics, per application; `sensitive.answers.topics` lists the topics and each application's
`draft.sensitiveAnswerIds` points to them; B4-X01), `Tracker.xlsx` and every generated document; never an API key,
OAuth token, wrapped key, the database or a log; it is written 0600 and atomically only at the path the
user chose in the save dialog, without changing that folder's permissions; it needs Touch ID / the password. The wipe revokes Gmail first (result reported when Google does
not confirm), then removes secrets, the database, both wrapped keys, logs, artifacts, the Rozgar browser
profile, Chromium storage and unfinished writes, and destroys the keychain item; only Chromium's
`SingletonLock` stays. The user's own Tracker folder is not touched. A packaged-build variant is not
automated: a fused build has no remote-debugging access to drive the Settings screen, and screen
capture is not allowed; the unpackaged runs cover the same main-process code.

## Reviewed Electronegativity findings (`security/electronegativity-allow.json`)

Electronegativity 1.10.3, Electron 45.3.0, 41 checks (5 global, 36 atomic); `AvailableSecurityFixesGlobalCheck`
excluded (it downloads Electron's release list; Electron is pinned and audited instead).

| Check | Where | Why it is accepted |
|---|---|---|
| `OPEN_EXTERNAL_JS_CHECK` (MEDIUM, tentative) ×5 src, ×5 out (entries with `count` 2 where one reviewed line occurs twice) | external-link opener, Gmail OAuth, prepare-only postings | every renderer-reachable URL goes through the https / public-host / confirm / rate-limit opener; Gmail opens only the Google OAuth URL it builds |
| `AUXCLICK_JS_CHECK` (MEDIUM, firm) | main window | every new window is denied and every navigation prevented for all web contents |
| `PRELOAD_JS_CHECK` (MEDIUM, firm) | main window | the preload exposes only `window.rozgar` (typed, frozen, one function per channel) |
| `CSP_GLOBAL_CHECK` (LOW) | built `index.html`; run-time header CSP; the `%ROZGAR_CSP%` placeholder | `'self'` is the `app://` origin serving only bundled files; the header CSP is computed at run time (asserted by tests) |

Each entry is `{ check, target, file, match, count, reason }` and covers at most `count` findings of that
check in that file whose source line contains `match` (B4-B02): one more finding of the same shape (a new
copy of a reviewed line anywhere in the file, which matters in `out`, where all of main is `main/index.js`)
is new. The `src` target (each TypeScript file on its own) is the primary anchor; `out` is gated with exact
counts per bundle file and is the only place the built CSP meta tag is seen. The scan fails on any new
finding, on an allowlist entry that covers fewer findings than its `count` (stale), on a file it
cannot parse, and on any network attempt other than its refused translation download. The built output
is down-levelled to ES2020 first, because the scanner cannot parse class private fields.

## Accepted npm advisories (`security/audit-allow.json`)

| Advisory | Package | Why | Expires |
|---|---|---|---|
| GHSA-w5hq-g745-h8pq (moderate) | uuid 8.3.2 via exceljs 4.4.0 (tracker worker) | the flaw needs a caller-supplied buffer with v3/v5/v6; exceljs only calls `v4()`; no Rozgar code imports uuid | 2027-05-17 |

The Electron runtime (`electron`, a devDependency) is gated like a shipped package (B4-B03); its own
install-time npm dependencies (`@electron/get`, `extract-zip`) are not shipped and are reported only.
Development tooling advisories (never shipped: electron-builder, eslint, vite/vitest, drizzle-kit, and
the scanner's separate install in `security/electronegativity/`, e.g. an old `tar`) are reported by `security:audit`, not gated.

## Open items found by M4-3

| Bug | Severity | Summary | Test |
|---|---|---|---|
| B4-02 | Low | export made the chosen folder 0700 (fixed, M4-F2) | `tests/integration/m4-3/export-wipe.test.ts`, `tests/e2e/m4-3-at-rest.spec.ts` |
| B4-03 | Low | export did not mark sensitive fields (fixed, M4-F2) | `tests/integration/m4-3/export-wipe.test.ts` |
| B4-04 | Medium | Rozgar browser session files kept the filled name and email (fixed, M4-F2) | `tests/e2e/m4-3-at-rest.spec.ts`, `tests/unit/m4-f2/browser-cleanup.test.ts` |
| B4-05 | Low | no FileVault / BitLocker recommendation (fixed, M4-F2) | `tests/security/m4-3/traceability.test.ts`, `tests/integration/m4-f2/disk-encryption.test.ts` |

All four were expected-fail tests (`it.fails` / `test.fail`) until fixed; they are normal assertions now.
