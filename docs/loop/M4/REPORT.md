# M4 — Hardening & packaging: milestone report

**Status:** exit criteria met. Every SECURITY §5 test is automated and green; `npm run dist:mac` builds an ad-hoc-signed `.dmg` with `SHA256SUMS`; the app installed from that `.dmg` completes a packaged discovery → prepare → approve → fill session against mocks (never submits); 0 open bugs of any severity; all suites green. Handed to the user on 2026-11-18 as uncommitted changes on `integration` (on top of the user's M3 commit `9f82602`).

## User decisions during M4
- **No bundled Tectonic.** Rozgar uses your TeX install (pdflatex first, else a Tectonic you installed) and says what to install when neither exists.
- **Ad-hoc signing** (no Apple Developer ID). First launch: right-click → Open once. A Developer-ID + notarization path is documented (`docs/setup/SIGNING.md`) and switched off.
- **GitHub Actions CI** plus the same checks as local scripts.
- **No screen capture** by Rozgar or by agents (enforced by a static test; WORKFLOW rule 9).
- After the exit check: fix the last three bugs before hand-off.

## What M4 delivers
| Area | Highlights |
|---|---|
| Packaging | `npm run dist:mac` → `release/Rozgar-0.1.0-arm64.dmg` (~122 MB, down from 147 MB) + `SHA256SUMS`. Hardened runtime, fuses, asar integrity; only native `.node` files outside the archive; test-only code is compiled out of the shipped bundle and the packaging hook refuses a test bundle. Entitlements trimmed to the two ad-hoc signing needs (evidence in SIGNING.md). |
| Install & packaged tests | `npm run release:install-test [-- --all]` (checksum, mount read-only, copy to temp, signature/fuses/contents, launch twice, encrypted DB, clean quit, no network via `lsof`); `npm run release:flow-test` (full mocked flow on a test-only copy of the installed app; the shipped build itself is checked to ignore test hooks). |
| Lifecycle | Clean shutdown on SIGTERM/SIGINT; one shutdown path stops scheduler, retention and tracker sync; a quit during wipe waits for it (and an interrupted wipe finishes at next start); macOS window restoration off (startup-stall fix). |
| Data & privacy | 90-day artifact retention (Settings → Data, 7–3650 days); approving resets the clock. Rozgar's Chrome clears site data per tab and wipes its profile (keeping only its privacy prefs) when closed; gstatic Safe-Browsing key fetch disabled. Screening answers now field-encrypted like the Profile (migration `0008_m4_f3_answer_crypto` + one-time conversion of existing rows). Export v3: profile and sensitive answers in `sensitive/`, `README.txt` inside, folder permissions untouched. One-time FileVault recommendation. |
| Carry-overs | Scheduled runs wait for "Finish setup"; tracker edits show within ~1 min with "Last synced"; "Last used" per key; a failed-ATS PDF opens for viewing (still never filled). |
| Security testing & CI | `docs/SECURITY-TESTS.md` maps every §4 control and §5 row to its tests (checked by a test). The former manual row is automated (DB unreadable without key, no PII in any file/log, tracker columns, file modes). `npm run security:scan` (Electronegativity, counted allowlist) and `npm run security:audit` (production + shipped deps incl. Electron; expiring allowlist). `.github/workflows/ci.yml` (macOS; pinned action SHAs verified against GitHub tags). |
| Docs | README (install, prerequisites, scripts), `docs/setup/{INSTALL,SIGNING,FIRST-RUN}.md`, SYSTEM_DESIGN and SECURITY updated, `docs/loop/M4/USER-CHECKLIST.md` (the real session you run). |

**Contract changes (pre-approved):** `Settings.data.artifactRetentionDays`, `Settings.onboarding.finishedAt`, `app.finishSetup()`, `SettingsView.status.secretsLastUsed` / `status.tracker.lastSyncedAt`. **Migration:** `0008_m4_f3_answer_crypto`. **No new runtime or root dev dependencies**; Electronegativity 1.10.3 lives in its own pinned install under `security/electronegativity/` (keeps its install scripts out of the app's tree). New npm scripts: `dist:mac`, `release:checksums`, `release:install-test`, `release:flow-test`, `security:scan`, `security:audit`; `test:e2e` now builds in e2e mode.

## Loop history
| Round | Agents | Outcome |
|---|---|---|
| Build A | M4-1 hardening ‖ M4-2 packaging | met acceptance |
| Build B | M4-3 security + CI ‖ M4-4 packaged flow + docs | met acceptance; M4-4 caught a wave-A CSP regression |
| Test 1 | Tester A functional/packaged ‖ Tester B security | 5 Low ‖ 8 (1 High: renamed binary loaded test hooks and decrypted the DB key silently) |
| Fix 1 | F1 integrity/lifecycle ‖ F2 privacy/tooling/docs | all fixed |
| Exit check | combined tester | all fixes confirmed, 0 Critical/High; 3 new (1 Medium, 2 Low) |
| Fix 2 | F3 | all fixed |

B2-FA04 (rare startup hang) was explained: it happens only when two e2e suites share one checkout (`docs/loop/M4/NOTES-startup.md`); the one-runner rule and watchdog stay.

## Final test state (internal `m4-work`, after F3)
- `npm run check`: **6973 passed**, 0 expected-fail
- `npm run test:security`: **4370 passed**
- `npm run security:scan`: passed
- `npm run test:e2e`: **216 passed**, 86 skipped (opt-in packaged specs); the one ✘ is the net guard's designed self-test
- `npm run dist:mac` OK · `release:install-test -- --all`: **79 passed**, 1 skipped (DevTools probe, by design) · `release:flow-test`: **5 passed**
- No keychain item, mounted image or Rozgar process left behind.

## Process notes (honest record)
- M4-2 ran macOS `screencapture` once before the no-capture rule reached it; it failed and wrote no image.
- M4-3 ran `electronegativity -h` once without the net guard; it tried to fetch its translations file from S3. Later runs were guarded.
- Testers A and B overlapped one packaged run (shared keychain item); no failure resulted. Rule added: one agent does packaged runs at a time.

## Not tested by agents (your checklist covers them)
Real job sources, a real Greenhouse form, Gmail, the real keychain "Always Allow" prompt, Gatekeeper right-click → Open, the FileVault notice on a Mac with FileVault off, Microsoft Edge, Windows, and `npm run security:audit` against the live registry (run once before pushing).

## Your action items
1. Run `npm ci`, then `npm run check` if you like.
2. Build and install: `npm run dist:mac`, then follow `docs/setup/INSTALL.md` (verify the checksum, drag to Applications, right-click → Open once).
3. Walk through `docs/loop/M4/USER-CHECKLIST.md`: real discovery with your keys, one real job prepared, read and approved, a real Greenhouse form filled up to (not including) Submit, you submit, then Applied + Tracker.xlsx row.
4. Optional before pushing: `npm run security:audit` (uses the network).
5. Review and commit. Pushing `.github/workflows/ci.yml` turns on CI.
