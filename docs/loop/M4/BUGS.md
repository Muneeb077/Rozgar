# M4 — bug ledger

Carried from M3 (see `docs/loop/M3/REPORT.md`): B3-X02, B3-09, B3-A04, B3-05, B3-06 → M4-1; B2-09, B1-03 → M4-2; gstatic requests, 90-day retention → M4-1; B2-FA04, cosmetic wording → M4-4.

## B4-01 — Scheduled runs gated on a proxy for "setup finished"
- Severity: Low
- Module: src/main/scheduler, src/renderer/src/screens/onboarding
- Found by: M4-1 builder (report) · Status: fixed (663b28c)
- Repro: finish first-run setup but skip "Find your first jobs" → no scheduled/catch-up run until the first manual "Find jobs now".
- Expected / Actual: "Finish setup" should itself enable the schedule. Orchestrator pre-approves a main-visible flag: `SettingsSchema.onboarding: { finishedAt: IsoDateTime | null }` (default null), set by a new `app.finishSetup()` channel (→ `{ ok: true }`), read by the scheduler gate; keep the current proxy as a fallback for profiles that finished setup before M4.

## B4-02 — Export chmods the user's chosen folder to 0700
- Severity: Low
- Module: src/main/index.ts (`data.export` handler), src/main/paths.ts
- Found by: M4-3 builder · Status: fixed (bbe5355, M4-F2): `writeExportFile` in `src/main/db/export.ts` writes the zip 0600 + atomic rename and never chmods the chosen folder
- Repro: `tests/integration/m4-3/export-wipe.test.ts` "B4-02" (`it.fails`), `tests/e2e/m4-3-at-rest.spec.ts` "B4-02" (`test.fail`): export into a 0755 folder.
- Expected / Actual: the export file is 0600 and the folder keeps its mode / the handler writes with `writePrivateFileAtomic`, whose `ensurePrivateDir(dirname(file))` makes the chosen folder (default `~/Downloads`) 0700. The file itself is correctly 0600 and nothing else is left there. Fix idea: a variant that writes 0600 + atomic rename without touching the parent (create it only if missing).

## B4-03 — Export does not mark sensitive fields
- Severity: Low
- Module: src/main/db/export.ts
- Found by: M4-3 builder · Status: fixed (bbe5355, M4-F2): export v2 — the Profile is in `sensitive/profile.json`, listed under `sensitive` (files + fields) in `rozgar-export.json`, plus `README.txt` (contents, not encrypted, never-included list)
- Repro: `tests/integration/m4-3/export-wipe.test.ts` "B4-03" (`it.fails`).
- Expected / Actual: the M4-3 card asks that sensitive fields in the export be marked (salary, work authorization, sponsorship, self-ID, contact) / `rozgar-export.json` holds the decrypted profile with no marker. Needs a format decision (e.g. a top-level `sensitiveFields: ["profile.salary", …]`, export version 2): orchestrator / user call.

## B4-04 — Rozgar browser keeps filled form values in plaintext session files
- Severity: Medium
- Module: src/main/apply/browser.ts (Rozgar Chrome profile `userData/apply-browser`)
- Found by: M4-3 builder · Status: fixed (8841510, M4-F2): CDP `Storage.clearDataForOrigin` on tab close / before close (+ cookies, cache), last tab closes the browser, and after exit the profile keeps only `Preferences` / `Secure Preferences` (`scrubBrowserProfile`, also at start-up and before launch)
- Repro: `tests/e2e/m4-3-at-rest.spec.ts` "B4-04" (`test.fail`): after a fill and quit, `apply-browser/Default/Sessions/Session_*` and `Tabs_*` contain the fixture's full name and email (the phone was not found).
- Expected / Actual: no plaintext PII at rest outside Tracker.xlsx's allowed columns (SECURITY §5) / Chrome's session restore keeps the form state. The folder is owner-only (0700/0600) and Wipe removes it, so the exposure is backups / copies of the profile (threat T1/T2). Fix ideas: delete `Default/Sessions` when the Rozgar browser closes and at startup, and/or session-restore prefs in `applyPrivacyPrefs`; the e2e test then flips to passing.

## B4-05 — No FileVault / BitLocker recommendation
- Severity: Low
- Module: src/main/readiness, src/renderer/src/screens/onboarding
- Found by: M4-3 builder · Status: fixed (365a01c, e320c27, M4-F2): one-time `info` notice from `fdesetup status` (readiness `checkDiskEncryption`); unknown = no notice; dismissal permanent; Windows skipped (BitLocker status needs admin)
- Repro: `tests/security/m4-3/traceability.test.ts` "B4-05" (`it.fails`): nothing in `src/` mentions FileVault.
- Expected / Actual: SECURITY §4.1 "First-run check recommends enabling FileVault / BitLocker" / not implemented (SECURITY.md now says so). Fix: a readiness notice (macOS `fdesetup status`) or a line in first-run setup.

## Status updates (orchestrator, after wave B)
- **B4-01** — fixed (663b28c, M4-4): `app.finishSetup()` → `settings.onboarding.finishedAt`; scheduler gate = resume imported AND (finished OR first search ran).
- **B2-FA04** — explained, environment only (`docs/loop/M4/NOTES-startup.md`): reproduced only with two e2e suites in one checkout (shared `out/` rebuild + fixed `out/e2e-path-probe/` deleted by the other suite → migration failure → modal "could not start" box before ready). Keep the one-runner rule and the watchdog. Follow-up hardening (Low, test-only): make the `security.spec.ts` path probe use a `mkdtemp` dir.
- **M4-4 regression catch:** M4-1's `DataPanel.tsx` value-imported contracts → zod in the renderer → CSP `eval` report; fixed in 663b28c with a guard test.

## Test round 1 — Tester B (security)

## B4-B01 — The shipped binary loads the e2e seams (main-process code) when started under the name "Electron"
- Severity: High
- Module: src/main/index.ts (`app.isPackaged` gates), src/main/applications/e2e-seams.ts, scripts/release/make-test-build.mjs
- Found by: Tester B (M4 round 1) · Status: fixed (3335e38)
- Repro: `ROZGAR_INSTALLED_APP=<temp copy of Rozgar.app from the .dmg> npx playwright test tests/e2e/m4-testerB-ispackaged-spoof.spec.ts --workers=1` (test "B4-B01", `test.fail`). The genuine fused binary creates a profile; then a `ditto` copy of the bundle gets the **same, unmodified** Mach-O hard-linked as `Contents/MacOS/Electron` (code-directory hash identical to the shipped one; nothing re-signed). Started with that profile and `ROZGAR_E2E_SEAMS=<file>`, it imports the file in main: marker `{"isPackaged":false,"decrypted":true,"length":64}` — the module ran in the main process and decrypted `db.key.enc` through `safeStorage` with no keychain prompt.
- Expected / Actual: SECURITY §4.4/§4.10 and M4-4's card: the shipped binary has no dev/test backdoor and no code can be injected into the process the keychain item trusts (cf. B1-RB2-05, DYLD) / Electron computes `app.isPackaged` from the executable's file name, so every packaged-only guard (seams loader, switch allowlist incl. `--remote-debugging-port`, env refusals, dev-server URL, `devTools`) turns off by renaming. Needs a same-user attacker (copy the app, add a hard link, set an env var), but it hands them the DB key, field key and every API key / Gmail token with the user's keychain consent the real app already has. `make-test-build.mjs` uses exactly this trick (plus a re-sign). Fix ideas: decide "packaged" from something the executable name cannot change (a build-time constant from electron-vite `define`, e.g. `__ROZGAR_TEST_SEAMS__ = false` in the production bundle so the seams loader and the unpackaged branches are compiled out; or `app.getAppPath()` inside `process.resourcesPath/app.asar`); build the M4-4 test build from a separately built asar with seams compiled in.

## B4-B02 — security:scan allowlist entries cover any number of new findings of the same shape
- Severity: Medium
- Module: scripts/security/lib.mjs (`applyScanAllowlist`), security/electronegativity-allow.json
- Found by: Tester B (M4 round 1) · Status: fixed (b05d9c4, M4-F2): entries carry `count`; each covers at most that many findings, an extra one is new, fewer is stale; `validateScanAllowlist` requires the count
- Repro: `tests/security/m4-testerB/m4-testerB.test.ts` "B4-B02" (`it.fails`): two findings with the reviewed check / target / file / code, different lines → both allowed, `fresh` is empty.
- Expected / Actual: SECURITY-TESTS "the scan fails on any new finding" / an entry is never consumed and has no count or line, and in the `out` target all of main is one file (`main/index.js`): a new `await deps.openExternal(url);`, `openExternal: (url) => shell.openExternal(url),`, `new BrowserWindow({` or `responseHeaders: {` anywhere in main passes unreviewed. Fix: each entry matches at most `count` findings (default 1), and the gate fails on extra matches.

## B4-B03 — security:audit never gates an advisory against the shipped Electron runtime
- Severity: Medium
- Module: scripts/security/audit.mjs (`shippedDevDependencies` drops `electron`), package.json (electron is a devDependency)
- Found by: Tester B (M4 round 1) · Status: fixed (b05d9c4, M4-F2): `electron` is in `RUNTIME_PACKAGES`, gated as shipped (a leaf: its install-time deps stay report-only)
- Repro: `tests/security/m4-testerB/m4-testerB.test.ts` "B4-B03" (`it.fails`): an advisory on `electron@45.3.0` is not "shipped", so it lands in "development tooling, report only".
- Expected / Actual: SECURITY §4.4 "security releases applied promptly", §4.10 / §5 "known-vulnerable deps blocked" / `npm audit --omit=dev` never sees Electron and the bundled-dev gate excludes it explicitly; Electronegativity's `AvailableSecurityFixesGlobalCheck` is excluded too, so nothing fails on a vulnerable Electron. Fix: treat `electron` (and `@electron/*` used at runtime, if any) as shipped in the audit gate.

## B4-B04 — make-test-build's "never release/ or /Applications" guard is bypassed by case and symlinks
- Severity: Low
- Module: scripts/release/make-test-build.mjs (`inside`, `makeTestBuild`)
- Found by: Tester B (M4 round 1) · Status: fixed (3335e38)
- Repro: `tests/security/m4-testerB/m4-testerB.test.ts` "B4-B04" (`it.fails`, macOS case-insensitive APFS): `makeTestBuild(missing, '<root>/RELEASE/testerB-probe')` and `makeTestBuild(missing, '<link to release>/testerB-probe')` are not refused; `release/testerB-probe` is created before `ditto` fails on the missing source.
- Expected / Actual: M4-4 card "it must never be written to `release/`" / `path.resolve` string compare, case-sensitive, links not resolved — `/applications/…` passes the same way. Today only `main()` calls it with a `mkdtemp` dir, so not reachable by accident. Fix: `realpathSync` the nearest existing parent and compare case-insensitively on darwin/win32.

## B4-B05 — Wipe and SIGTERM/SIGINT leave the retention timer and the trailing tracker sync armed
- Severity: Low
- Module: src/main/index.ts (`stopServices`, `will-quit` listener in `startServices`, `onShutdownSignal`)
- Found by: Tester B (M4 round 1) · Status: fixed (3335e38)
- Repro: `tests/security/m4-testerB/m4-testerB.test.ts` "B4-B05" (`it.fails`): `retention.stop()` / `sync.dispose()` run only in an `app.once('will-quit')` listener; `stopServices()` (quit, wipe, signals) does not call them, and the signal path ends with `app.exit(0)`, which never emits `will-quit`.
- Expected / Actual: B3-X02 "cancelled on quit" (and the sync's own doc: "quit / wipe") / a focus inside the 30 s window before a wipe or a signal leaves the trailing sync to fire while the tracker host is closed / the DB is closed or being deleted (it then fails and logs; during a wipe that can recreate `logs/` after the sweep). No data loss seen; ordering hazard. Fix: call `s.retention.stop(); s.sync.dispose();` at the start of `stopServices`.

## B4-B06 — A SIGTERM/SIGINT during a wipe exits half-way (nothing deleted yet)
- Severity: Low
- Module: src/main/index.ts (`onShutdownSignal` vs the `data.wipe` handler)
- Found by: Tester B (M4 round 1) · Status: fixed (3335e38)
- Repro: `tests/security/m4-testerB/m4-testerB.test.ts` "B4-B06" (`it.fails`, wiring check). Code path: `wipe()` awaits `stopServices()`, then revokes Gmail and deletes the data; the signal handler awaits the **same** `stopServices()` promise and then calls `app.exit(0)` at once, so the process ends right after the services stopped — before revoke and before any file is removed. On the next start the profile is intact (keys, DB, token), although the user confirmed "Delete everything".
- Expected / Actual: wipe either completes or is reported as not done / silently not done (logout or `kill` during a wipe). Fix: when the wipe gate is set, the signal handler awaits the wipe promise (bounded by the hard-exit timer) before exiting, or writes a "wipe pending" marker that the next start finishes.

## B4-B07 — Shipped entitlements include allow-unsigned-executable-memory, which the app does not need
- Severity: Low
- Module: build/after-pack.cjs (`HARDENED_ENTITLEMENTS`), build/entitlements.mac.plist
- Found by: Tester B (M4 round 1) · Status: fixed (3335e38)
- Repro: `tests/e2e/m4-testerB-ispackaged-spoof.spec.ts` "B4-B07" (packaged, opt-in): a copy re-signed ad hoc with the hardened runtime and only `allow-jit` + `disable-library-validation` starts, opens the encrypted DB, loads the renderer, logs no error and exits 0 on SIGTERM (passes).
- Expected / Actual: least privilege (SECURITY §3.2; `build/after-pack.cjs` calls them "the ones Electron's V8 needs") / `allow-unsigned-executable-memory` lets any code in the process map W+X memory without MAP_JIT (V8 uses MAP_JIT under `allow-jit`). Not yet exercised without it: the pdf.js worker and the tracker `utilityProcess` (helpers inherit the same entitlements) — run the packaged flow once before dropping it.

## B4-B08 — JavaScript in app.asar.unpacked is not integrity-checked: a modified file runs in main
- Severity: Medium
- Module: electron-builder.yml (whole `better-sqlite3-multiple-ciphers` package unpacked), SECURITY §4.10 claim
- Found by: Tester B (M4 round 1) · Status: fixed (3335e38)
- Repro: `tests/e2e/m4-testerB-ispackaged-spoof.spec.ts` "B4-B08" (packaged, opt-in, `test.fail`): append a line to `Contents/Resources/app.asar.unpacked/node_modules/better-sqlite3-multiple-ciphers/lib/index.js` in a temp copy, start the fused binary → the line runs (marker written) in the main process, before the DB opens.
- Expected / Actual: SECURITY §4.10 "Electron fuses + ASAR integrity stop tampering with the installed app's code" / asar integrity covers only files read from the archive; the unpacked JS (and the `.node`, loadable because `disable-library-validation`) are not checked at load, and macOS does not re-check the bundle seal of a non-quarantined, ad-hoc app. Same-user attacker, same keychain trust as B4-B01. Fix: unpack only `**/*.node` (`asarUnpack`) so the JS stays inside the checked archive; document the `.node` + library-validation residual of ad-hoc signing in SECURITY §6.

### Notes (Tester B, not bugs)
- **B4-02 variants:** none. Every other `writePrivateFileAtomic` / `ensurePrivateDir` caller writes below userData; the tracker keeps the user's file mode and never chmods its folder (`tests/security/m4-testerB` "B4-02 variants").
- **B4-04 severity (Medium) confirmed.** The at-rest e2e greps every other Rozgar-browser profile file (Web Data, History, Preferences, Local/Session Storage, Cache) and finds nothing for the mock flow, but that proof is partial: LevelDB tables (Local/Session Storage, IndexedDB) are Snappy-compressed and Cache entries may be gzip'd, so a byte grep can miss PII there, and the mock ATS page stores nothing in site storage while a real ATS page may. The B4-04 fix should clear the Rozgar browser's site data (or the whole `Default/` except cookies the user wants) after a fill, not only `Sessions/`.
- **B4-03, B4-05 (Low) confirmed** as filed. B4-02 (Low) confirmed.
- **Retention:** symlinks / hard links / non-numeric names / hostile `artifactRetentionDays` all safe (tests added). A directory swapped for a symlink between `lstat` and `readdir` would be followed, but only by someone who can already write the 0700 artifacts folder (no gain). Sweeps and `writeRevision` are synchronous on the main thread, so no prepare/fill interleaving.
- **Keychain item collisions:** every packaged run (Tester A's install test and this one) uses the one `rozgar Safe Storage` item; deleting it "before and after" can break a concurrent packaged run of the other tester. Packaged runs should be serialized across agents.

## B4-A01 — Approving an old draft does not protect its files from retention
- Severity: Low
- Module: src/main/applications/repo.ts (`approve`), src/main/retention
- Found by: Tester A (M4 round 1) · Status: fixed (97642f7, M4-F2): `repo.approve` updates `updated_at`
- Repro: `tests/integration/m4-testerA/retention-flow.test.ts` "B4-A01" (`it.fails`): prepare, age the files and `updated_at` to 120 days, approve, sweep.
- Expected / Actual: M4-1 keeps the files of a prepared/approved/filled application "not yet older than the limit since its *last* change"; the approval the user just gave is that change, so the files stay / `repo.approve` leaves `updated_at` alone ("approving is not an edit"), so the next start-up or daily sweep deletes the approved PDFs and Fill then refuses ("The generated file is missing; re-run Prepare.") — the user must prepare and approve again. Rare (needs a draft older than the limit). Fix idea: the sweep also protects an application whose `approvedRevision === revision` while `prepared`/`filled`, or records an approval time and uses the later of the two.

## B4-A02 — Docs say macOS 12, the app needs macOS 13
- Severity: Low
- Module: docs/setup/INSTALL.md, README.md
- Found by: Tester A (M4 round 1) · Status: fixed (d99cb1e, M4-F2): INSTALL "macOS 13 or newer", README "macOS 13+"
- Repro: `tests/unit/m4-testerA/release-docs.test.ts` "B4-A02" (`it.fails`); `plutil -p Rozgar.app/Contents/Info.plist` → `LSMinimumSystemVersion => 13.0` (Electron 45's own value).
- Expected / Actual: the documented minimum matches the bundle / INSTALL.md "Rozgar runs on macOS 12 or newer", README "macOS 12+": a macOS 12 user downloads it and macOS refuses to open it. Fix: say macOS 13 (Ventura) or newer.

## B4-A03 — Checklist checksum step tells the user to stop on a harmless FAILED line
- Severity: Low
- Module: docs/loop/M4/USER-CHECKLIST.md §1 (also INSTALL.md / README wording)
- Found by: Tester A (M4 round 1) · Status: fixed (d99cb1e, eb3812d, M4-F2): `shasum -a 256 -c --ignore-missing SHA256SUMS` in the checklist, INSTALL and README
- Repro: `tests/unit/m4-testerA/release-docs.test.ts` "B4-A03" (`it.fails`). With only the `.dmg` and `SHA256SUMS` in a folder, `shasum -a 256 -c SHA256SUMS` prints `Rozgar-0.1.0-arm64.dmg: OK`, then `Rozgar-0.1.0-arm64.dmg.blockmap: FAILED open or read`, and exits 1.
- Expected / Actual: one unambiguous instruction / the checklist says a missing-file line "may say it is missing" and, on the next line, "If it says **FAILED**: stop, delete the file". (INSTALL.md is precise: "If the `.dmg` says FAILED".) Fix: `shasum -a 256 -c --ignore-missing SHA256SUMS` in INSTALL, README and the checklist (verified: prints only the `.dmg` line, exit 0), or "if the `.dmg` line says FAILED".

## B4-A04 — `checksums.mjs --verify` throws on a SHA256SUMS entry that names a directory
- Severity: Low
- Module: scripts/release/checksums.mjs
- Found by: Tester A (M4 round 1) · Status: fixed (3335e38)
- Repro: `tests/unit/m4-testerA/release-docs.test.ts` "B4-A04" (`it.fails`): add a line `<64 hex>  ..` to SHA256SUMS, run `node scripts/release/checksums.mjs --verify <dir>`.
- Expected / Actual: a reported problem, exit 1 / an `EISDIR` stack trace from `sha256File`, exit 1. Fails closed (install-test and make-test-build stop); only the message is wrong. Fix: check `statSync(file).isFile()` before hashing.

## B4-A05 — README script table is incomplete
- Severity: Low
- Module: README.md
- Found by: Tester A (M4 round 1) · Status: fixed (d99cb1e, M4-F2): README lists every npm script; test:security scope incl. tests/integration/m4-3
- Repro: `tests/unit/m4-testerA/release-docs.test.ts` "B4-A05" (`it.fails`).
- Expected / Actual: every npm script listed with its real scope / `security:scan`, `security:audit` and `release:flow-test` are missing (the flow test is shown only as `node scripts/release/make-test-build.mjs`), and `test:security` is described as "Only the security suite (`tests/security`)" while it also runs `tests/integration/m4-3`.

## M4 exit check (combined functional + security retest)

## B4-X01 — Sensitive Profile values are copied, unencrypted and unmarked, into screening answers and the export's main JSON
- Severity: Medium
- Module: src/main/tailoring/answers.ts (Profile-origin answers), src/main/db/schema.ts (`answer.answer`), src/main/db/export.ts
- Found by: M4 exit checker · Status: fixed (8c90ed7, M4-F3): every answer row's text and citations are field-encrypted (`src/main/db/answer-crypto.ts`, blob columns via migration `0008_m4_f3_answer_crypto`, one-time idempotent conversion of plaintext rows in `initCore`); export v3 puts answers to sensitive-topic questions in `sensitive/answers.json` (listed under `sensitive`, ids in `draft.sensitiveAnswerIds`); SECURITY §4.1/§4.12 updated. Tests: `tests/security/m4-exit/sensitive-copies.test.ts`, `tests/security/m4-f3/answer-crypto.test.ts`
- Repro: `tests/security/m4-exit/sensitive-copies.test.ts` "B4-X01" (`it.fails`): `structuredAnswer()` copies sponsorship / salary / self-ID (incl. `genderSelfDescribe`) from the Profile verbatim into the draft's answers; the `answer` table stores them in a plain `text` column; `buildExportEntries` puts them in `rozgar-export.json` → `applications[].draft.answers`, outside `sensitive/`.
- Expected / Actual: SECURITY §4.1 "field-level encryption … self-ID, salary, sponsorship … stay protected even in a decrypted DB dump or debug export" and the B4-03 decision ("sensitive fields … go in a separate `sensitive/` section") / every prepared application holds a plaintext copy (protected by SQLCipher only) and the export lists it with the non-sensitive data; README.txt only says answers "may repeat some of them". Fix ideas: field-encrypt Profile-origin answers of sensitive fields (or store a reference to the Profile field and resolve it at fill time), export them under `sensitive/` (or mark `answers[].sensitive`); at minimum correct SECURITY §4.1.

## B4-X02 — Docs: security:audit level and the FileVault notice
- Severity: Low
- Module: README.md, docs/loop/M4/USER-CHECKLIST.md §2
- Found by: M4 exit checker · Status: fixed (8c90ed7, M4-F3): README says "moderate or higher"; USER-CHECKLIST §2 has a FileVault recommendation line (turn on or dismiss), §6 notes the last tab closes the Rozgar browser. Test: `tests/unit/m4-exit/docs.test.ts`
- Repro: README scripts table says `security:audit` "fails on a high/critical advisory"; `scripts/security/audit.mjs` gates `--audit-level=moderate` (as the M4-3 card and SECURITY-TESTS say). USER-CHECKLIST §2: "No warning … is shown at the top of the window (if one is, install what it names and restart Rozgar)"; with FileVault off the B4-05 info notice shows there and names nothing to install.
- Expected / Actual: docs match the script and the app / they don't. Fix: "moderate or higher"; a checklist line for the FileVault notice (a recommendation: turn FileVault on or dismiss it).

## B4-X03 — The "no e2e bundle in a package" guard runs only in dist-mac.mjs
- Severity: Low
- Module: scripts/release/dist-mac.mjs, build/after-pack.cjs
- Found by: M4 exit checker · Status: fixed (8c90ed7, M4-F3): checks moved to `scripts/release/bundle-checks.mjs` and run by `build/after-pack.cjs` on every electron-builder run (dist-mac.mjs keeps its out/ check; a direct `electron-builder --mac dir` on an e2e out/ now fails). Test: `tests/security/m4-exit/packaging-guard.test.ts`
- Repro: `npm run test:e2e` leaves `out/` as the e2e bundle (seams loader present, `shippedRules = app.isPackaged`). `dist-mac.mjs` refuses it, but `build/after-pack.cjs` (run by every electron-builder invocation) checks nothing, so `npx electron-builder --mac` (any packaging that skips `npm run build`) after an e2e run ships the B4-B01 behaviour again (rename the binary → seams load). `dist:win` is safe only because its script runs `npm run build` first.
- Expected / Actual: the shipped-bundle check cannot be skipped by calling the builder directly / it can (developer footgun, not reachable through the documented scripts). Fix: run the `e2eCodeInDir` / `shippedAppProblems` check in `afterPack` and fail the build there.
