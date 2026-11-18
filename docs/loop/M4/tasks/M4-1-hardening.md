# M4-1 — Main-side hardening & carry-overs (builder card)

**Spec:** SECURITY §4.1 (artifact retention), §4.6 (Rozgar browser), §4.12 (data lifecycle); SYSTEM_DESIGN §5.1 (settings, tracker sync); M3 BUGS.md open items. Reuse M3's `ui/` for any renderer change.

## Deliverables
1. **90-day artifact retention (SECURITY §4.1):** new `src/main/retention/`. At startup (after services start) and once a day, delete generated artifacts (resume/cover-letter PDFs, `.tex`, fill logs, any per-application temp output) older than `settings.data.artifactRetentionDays` (pre-approved contract, default 90). Never delete: the DB, the master resume/content pool, `Tracker.xlsx`, artifacts of an application whose status is `prepared`/`approved`/`filled` and not yet older than the limit since its *last* change. Applications whose files were removed keep their DB row; `openArtifact` then returns a clear "file was removed after N days" error. Owner-only perms preserved. Setting editable in Settings → Data (number input, 7–3650).
2. **B3-A04:** no scheduled or catch-up discovery run until first-run setup is finished (onboarding complete flag); after it finishes, normal schedule + catch-up resume.
3. **B3-X02:** tracker read-back: a focus inside the 30 s throttle schedules **one trailing sync** when the window ends (coalesced; cancelled on quit), so an edit made in Excel shows up within ~30 s of switching back. Update USER-CHECKLIST §5 wording only if behaviour still differs.
4. **B3-05 / B3-06:** `status.secretsLastUsed` (set when a key is actually used for a request or a successful `secrets.test`; never stores anything about the value) and `status.tracker.lastSyncedAt`; shown in Settings (key cards: "Last used …"; tracker: "Last synced …").
5. **B3-09:** a resume PDF that failed the ATS check can be **opened for viewing** (`openArtifact`), clearly labelled "Failed ATS check — not used"; uploading/filling it stays refused (main-side check unchanged).
6. **gstatic (M2 carry-over):** find why the Rozgar Chrome (system Chrome driven by playwright-core) requests `www.gstatic.com`; disable it with launch flags/prefs if possible (e.g. component/variations/field-trial/optimization-guide/translate/safe-browsing-lookups — justify each); keep `update.googleapis.com` only if disabling it is unsafe; record findings in `docs/loop/M4/NOTES-browser.md`. Assert in an e2e/net-log test that the remaining hosts are exactly the documented list.

7. **No screen capture (user decision 2026-11-17):** Rozgar never takes screenshots or recordings: no `page.screenshot` / `capturePage` / `desktopCapturer` / screen-recording APIs anywhere in `src/`. Add a static test in `tests/security/m4-1/` that fails if any appears.

## Acceptance
- Unit tests with fake clock + temp dirs for retention (boundaries: 89/90/91 days, protected statuses, symlinks not followed, files outside the artifacts dir never touched).
- Tests for B3-A04, B3-X02, B3-05/06, B3-09 (flip any existing `it.fails` for these to `it`).
- Targeted e2e only (`--workers=1`): Settings shows last used / last synced / retention.
- `npm run check` and `npm run test:security` green.

**Files owned:** `src/main/retention/**` (new), `src/main/scheduler/**`, `src/main/sync/**`, `src/main/secrets/**` (last-used only), `src/main/tracker/service.ts` (status only), `src/main/applications/artifacts*` / `openArtifact` path, `src/main/apply/` browser launch options only, `src/shared/contracts/settings.ts` (pre-approved fields only), the wiring blocks of these modules in `src/main/index.ts`, `src/renderer/src/screens/settings/**`, `docs/loop/M3/USER-CHECKLIST.md` §5, `docs/loop/M4/NOTES-browser.md`, tests (`tests/{unit,integration,security}/m4-1/**`, `tests/e2e/m4-1-*.spec.ts`).
**Not yours:** packaging, `electron-builder.yml`, `package.json`, the quit/signal block of `src/main/index.ts` (M4-2).
