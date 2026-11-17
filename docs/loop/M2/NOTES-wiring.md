# M2-5 main-process wiring — notes (builder)

All wiring is in `src/main/index.ts`, one block per module in `startServices(core)`.

## Startup order
1. Module load: switch/env refusal, `app://` scheme, wipe gate, **ReauthGate** (`createElectronReauthPrompter` with
   `systemPreferences` / `dialog` read per call, `senderAlive`), router =
   `gateHandlers(reauthHandlers(handlers, gate, { secretConfigured, currentSettings }), wipeGate)`.
2. `whenReady`: harden session, `app://` handler, production menu, `router.register(ipcMain)`.
3. `startCore()`: private dirs → logger → encrypted DB + migrations (0000–0004) → field key → secrets → settings →
   HttpClient. Core handlers: secrets, settings (re-registered with Gmail status later), `data.wipe`. TeX temp sweep.
4. `startServices(core)` (any failure: error box, exit 1):
   e2e seams (unpackaged + `ROZGAR_E2E_SEAMS` only) → profile → LLM gateway (+ usage, redaction from Profile) →
   content repo + scoring (+ content handlers) → tailoring (+ `ai.usage` / `ai.previewRequest`) → tracker
   (ExcelJS in a utility process) → Gmail (`init`, handlers, settings with `gmailStatus`) → key tests → ingestion →
   applications + apply orchestrator (`applications.*`) → tracker sync + `settings.chooseTrackerFolder`
   (folder dialog → `setTrackerFolder` → `ensureWorkbook`) → discovery + scheduler (`jobs.*`, `discovery.*`).
5. Main window, then `afterWindow()`: tracker sync (`startup`), sync on every `browser-window-focus` (throttled 30 s;
   a no-op while no tracker folder is chosen),
   and the scheduler is armed **once the master resume is imported** (`content.getTemplate() !== null`; re-checked
   on every content change). Before that a catch-up run has nothing to score against (and every fresh-profile e2e
   launch would otherwise poll the real job boards). `discovery.runNow` works regardless.
6. Every discovery start (scheduled or manual) also starts a tracker sync (SYSTEM_DESIGN §3.4).

## Shutdown order (`stopServices`, once; used by quit and wipe)
`before-quit` (prevented once) → scheduler.stop (cancels a run) → applications.dispose (aborts prepares) →
`apply.dispose()` (confirmation watchers, Rozgar browser; ≤ 5 s) → `closeSharedExcelHosts()` (waits for the tracker
request in flight, kills the utility process; ≤ 5 s) → `app.quit()` → `will-quit`: `core.close()` (DB).

Wipe: confirm (re-auth gate + main's dialog) → `close()` starts `stopServices()` and closes the DB → session clear →
`wipe()`: await `stopServices()` → `gmail.wipe()` (revoke; never throws) → remove `applyProfileDir(userData)` →
`wipeLocalData` → `gate.clearGrace()` → relaunch.

## "Did you submit?"
The apply service's `onUnconfirmed(id, reason)` goes to `applications.onUnconfirmed`: the application stays `filled`,
is kept in `pendingConfirmations()` and logged. **The frozen contracts have no main → renderer event**, so nothing is
pushed yet (contract change requested). Until then the UI can list `applications.list({ statuses: ['filled'] })` and
ask; "yes" = `applications.markApplied`.

## SECURITY §4.6 limits (in `src/main/applications/limits.ts`)
Checked by `applications.fill` before the orchestrator runs, only when Rozgar will automate (fillable ATS form or Gmail
draft; prepare-only links are never limited). Daily soft cap = `settings.discovery.dailySoftCap` applications acted
on (filled / drafted / marked applied) since local midnight; company cooldown = no other application at the same
company row or normalized employer name filled or applied within `companyCooldownDays`. The application itself never
counts. Refusal = user-facing `FAILED` message pointing at Settings. New column `application.filled_at`
(migration `0004_m2_5_filled_at`).

## Tracker host (B2-02)
`src/main/tracker/excel-host.ts`: `electronUtilityForker` (main) / `nodeForker` (`child_process.fork`, tests and
Electron-as-Node), same message protocol (`worker.ts` answers on `process.parentPort` or `process.send`). Per child:
RSS cap = memoryMb + 96 MB (child's own watchdog → exit 87; main also samples `app.getAppMetrics()`), V8 heap cap
2 × memoryMb, per-request timeout (default 768 MB / 30 s), idle kill after 15 s. OOM, timeout, crash → typed
`ExcelWorkerError` (service: `too_large` / `io_error`); the next request starts a fresh child; main is never at risk.

## e2e seams (`src/main/applications/e2e-seams.ts`)
Unpackaged only: `ROZGAR_E2E_SEAMS=<module>` replaces `http`, LLM providers, the browser launcher and confirmation
timings, and gets the services via `ready()`. `tests/integration/m2/e2e-seams.ts` is the module the flow spec bundles.
Every e2e spec that wipes, replaces/clears secrets or touches Gmail stubs `systemPreferences.canPromptTouchID` /
`promptTouchID` in main first.

## Not done here
Screening questions are not captured before fill (prepare gets `questions: []`); artifact retention (90 days);
`data.export` (still NOT_IMPLEMENTED); cover-letter PDF (text artifact only); a "recreate tracker" action.

## Packaged check (2026-11-16, macOS arm64, `/private/tmp/rozgar-m2-5-pkg`, temp `--user-data-dir`, binary spawned directly)
- Clean build: starts (`database opened`, migrations 0000–0004 incl. `0003_m2_fix_b11_board_backlog`, `services started`,
  `renderer loaded` app://rozgar); `ROZGAR_E2E_SEAMS` set in the environment is ignored.
- Through the real wiring (temporary, uncommitted probe gated by a marker file, because a fused build cannot be driven
  from outside): `tracker.ensureWorkbook/appendApplied/readStatuses` ran in the utility process
  `Rozgar Tracker|node.mojom.NodeService` loading `out/main/tracker-worker.js` from `app.asar` (no `asarUnpack`
  needed); the browser host launched system Chrome (`about:blank`) and `apply.dispose()` closed it.
- A rebuilt (re-signed) app finds the previous run's `rozgar Safe Storage` item and macOS asks for keychain access:
  delete the item before every run of a new build, not only after.
- The packaged app (before and after M2-5) does not quit on SIGTERM on macOS; quit via the app menu / Cmd-Q.
