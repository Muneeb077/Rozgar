# M4-F2 — Privacy, export, security tooling, docs (fixer card, round 1)

Bugs (see `docs/loop/M4/BUGS.md`): **B4-04**, **B4-B02**, **B4-B03**, B4-02, B4-03, B4-05, B4-A01, B4-A02, B4-A03, B4-A05. Fixer rules (WORKFLOW): regression tests exist as `it.fails`/`test.fail` — make them pass and flip them; add more where needed. **No full e2e suite and no packaged runs this round** (F1 owns both): run your targeted specs with `--workers=1`.

## Decisions (orchestrator)
- **B4-04:** after a fill session ends (tab/browser closed, or app quit), clear the Rozgar browser profile's **site data and form/session state** — Sessions, Current/Last Session/Tabs, Web Data autofill entries, History, Local/Session Storage, IndexedDB, Cache, Cookies for the job site — while keeping only what the browser needs to start (no saved logins exist; autofill stays disabled). Prefer CDP `Storage.clearDataForOrigin` / `Network.clearBrowserCookies` + `BrowsingData`-equivalent before close, plus deleting the session files after the browser exits. Assert by searching the profile (incl. decompressed Snappy/LevelDB if feasible; at least by checking those files/dirs are empty or absent) for the fixture's name/email/phone.
- **B4-02:** writing the export must not change the chosen folder's mode; only the export file is 0600 (atomic write into the folder without chmodding it).
- **B4-03:** sensitive fields (self-ID, salary, sponsorship/work authorization, anything encrypted at rest) go in a separate `sensitive/` section of the export, plus a short `README.txt` in the zip explaining what's in it and that it's unencrypted.
- **B4-05:** a one-time app notice (existing `app.notices`, kind `info`) when disk encryption is off: macOS `fdesetup status` (no root needed; treat errors as "unknown" → no notice); Windows: skip unless a no-admin check exists. Text recommends FileVault/BitLocker; dismissible; never repeats after dismissal.
- **B4-A01:** approving (and any user edit) counts as a change for retention: `repo.approve` updates `updated_at`.
- **B4-B02:** Electronegativity allowlist entries are counted: each entry states the expected number of findings (or exact locations by a stable anchor); any extra finding fails. Built `out/main` is one file — prefer anchoring by the source location (scan `src/` as the gate; `out/` only for checks that need built output) and say which you chose.
- **B4-B03:** `security:audit` also gates advisories for `electron` (and `electron`-runtime packages shipped in the app, e.g. `@electron/*` if shipped) even though they're dev deps.
- **B4-A02/A03/A05:** INSTALL/README say macOS 13+; checklist checksum step uses `shasum -a 256 -c --ignore-missing SHA256SUMS`; README scripts table complete and accurate.

## Acceptance
- All listed bugs' tests pass; `npm run check` and `npm run test:security` green; targeted specs green (`m4-3-at-rest`, export/wipe, apply/fill specs touching the browser profile).

**Files owned:** `src/main/apply/**` (browser profile/session cleanup), the export code (`data.export`), `src/main/app-notices/**` + `src/main/readiness/**` (B4-05), `src/main/applications/repo.ts` (approve `updated_at`), the wiring blocks of these modules in `src/main/index.ts`, `scripts/security/**`, `security/**`, `docs/SECURITY.md` + `docs/SECURITY-TESTS.md` (rows for your bugs), `README.md`, `docs/setup/INSTALL.md`, `docs/loop/M4/USER-CHECKLIST.md`, tests for these (`tests/**/m4-f2/**`, and flipping the existing expected-fail tests for your bugs), `docs/loop/M4/BUGS.md` (your bugs' status lines).
**Not yours:** build config, packaging scripts, seams, shutdown/wipe (F1).
