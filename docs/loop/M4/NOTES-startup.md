# B2-FA04 — start-up hang under load: M4-4 investigation

**Result: the hang was reproduced, and only when two e2e suites ran at once. It is a test-environment
collision, not an app bug.** Two suites share fixed paths in the checkout. The clearest one is
`tests/e2e/security.spec.ts` › "install path with special characters", which copies `out/` into
`out/e2e-path-probe/` and deletes it in `afterAll`. Each `npm run test:e2e` also starts with `npm run build`, which rewrites
`out/` while the other suite's apps start. When the other suite deletes
or rewrites the files an app is starting from, that app either fails to open its DB (the migrations are
gone) and stops at Rozgar's modal "Rozgar could not start" error box, or (if `out/main` itself is
replaced) at Electron's modal "A JavaScript error occurred in the main process" box. Both are modal:
no window, no quit, which is exactly B2-FA04. The JS-error box appears before `ready`, which matches the
M3 stalls at `will-finish-launching`. Under load, the timing gap is larger. **No app change was needed;
the watchdog, the diagnostics and the one-full-e2e-runner-at-a-time rule stay.** The M4-2
restoration fix ("reopen windows?" alert) stays too; that alert could not be triggered with the dev
Electron used by the e2e suite (below).

## What was known
- M2 (Tester A): 3 of 8 full e2e runs, while another agent's suites ran on the same machine (load 8–11):
  one launch per failing run never opened its window and `close()` then hung; always the first launch of a
  spec file. No stack captured.
- M2-G added the watchdog (`tests/e2e/net-guard/startup-watchdog.cjs` + the launcher in `net-guard.ts`):
  phase log, Node report on SIGUSR2, `sample` of main, process tree, kill.
- M3 (M3-4 builder and a fixer, same seconds): three launches stopped at phase **`will-finish-launching`**
  (after Electron's `will-finish-launching`, before `ready`) — only while **two full e2e suites ran at
  once**. M3 Tester A's three single-suite runs had none. Rule since then: one full e2e runner at a time.
- M4-2: after an abnormal exit, AppKit can show a modal "reopen windows?" alert *before* the app finishes
  launching, i.e. exactly between `will-finish-launching` and `ready`; start-up stalls until someone
  answers. Fixed in `src/main/index.ts` (before `ready`):
  `systemPreferences.registerDefaults({ ApplePersistenceIgnoreState: true, NSQuitAlwaysKeepsWindows: false })`.
  That code runs for every build (packaged and the unpackaged e2e app).

## What M4-4 ran (2026-11-17, MacBook arm64, 8 cores)
| Attempt | Setup | Result |
|---|---|---|
| Stress spec, 5 rounds | `ROZGAR_E2E_STARTUP_STRESS=5` (`tests/e2e/m4-4-startup-stress.spec.ts`): 8 busy-loop processes (one per core) + a disk writer churning 64 MB files with `fsync`; per round 3 apps started at the same time, then one app SIGKILLed after its window loaded and restarted on the same profile | 20/20 launches opened their window: parallel 1.0–3.8 s, after-SIGKILL restart 0.8–1.7 s, 1-min load average 4.5 → 80. No start-up watchdog trip. Five `close()` calls hit the *slow native teardown* path (main had run its `exit` handler; the process took > 20 s to disappear at load ≈ 20–80) — already handled by the launcher (kill, resolve, diagnostics kept), not a start-up hang. |
| Restoration alert, without the fix | Temporary local build with the `registerDefaults` line removed (reverted before any commit): 8 launches each SIGKILLed at 0 / 300 / 800 / 1500 / 3000 ms or right after the first window, each followed by a restart on the same profile | 8/8 restarts opened their window in 0.46–0.59 s. No alert, no stall, and no `~/Library/Saved Application State/com.github.Electron.savedState` was written. The alert path did not trigger with the dev Electron launched by Playwright on this machine, so it is not confirmed as the e2e cause; it stays the leading hypothesis because of where the M3 stalls stopped. |
| Saved state check | `~/Library/Saved Application State` before and after every run above | No entry for Electron or Rozgar at any point. |
| Two suites at once, 3 rounds | two Playwright processes started together, each running `flow wipe net-guard m3-exit m4-2-signals app security m3-1-ui` (65 tests) with its own `--output`; load 13–22 | **3 of 6 suite runs failed, always in `security.spec.ts` › install path › "pct%2e%2e"** (the last case before the other suite's `afterAll` deletes `out/e2e-path-probe`). Once it was a full B2-FA04 hang: the watchdog tripped after 25 s at phase `ready`, and the app's own log read `database open failed … Database migration failed`, so the app was waiting on its "could not start" error box. Twice the preload was already gone (`window.rozgar` undefined). Every other test passed in all 6 runs. |
| Repeat runs (one runner) | 5 × the packaged flow (`node scripts/release/make-test-build.mjs`) and 5 × `flow wipe net-guard m3-exit m4-2-signals` (28 tests); then two full `npm run test:e2e` | 25/25 packaged, 140/140 targeted, full e2e 198 passed / 83 skipped (opt-in), no watchdog trip |

## Ruled out
- **CPU starvation alone** (every core busy, load ≈ 80): slower start (≤ 3.8 s), never a hang.
- **Slow disk** (continuous 64 MB `fsync` writes in the same temp dir as the profiles and the SQLCipher
  DB): no effect beyond the CPU case.
- **Parallel launches** (3 at once, separate profiles; the single-instance lock is per profile): no
  interference.
- **Restart after an abnormal exit** (SIGKILL during start-up or after the window): no stall, with or
  without the restoration fix, and no saved window state written.
- **Main's start-up awaits** (`startCore` → `startServices` → window): with intact files every phase
  finished in < 4 s under the heaviest load tried. The one stall at `ready` came from a DB open failure
  caused by the collision above, followed by the intended modal error box. That is correct behaviour for
  a user: start-up either completes or reports an error, never silently.

## What stays
- The watchdog: a hang still fails fast (25 s) with phases, a Node report, a `sample` of main and the
  process tree in `test-results/startup-hang-*/`, so a recurrence names its phase.
- The M4-2 restoration fix.
- The process rule: **one e2e runner per checkout at a time** (the only setting in which the stall was ever
  seen, and now explained). Two agents in *different* worktrees each have their own `out/`; the collision
  needs a shared checkout or a shared fixed path.
- Possible later hardening (not done, not M4-4's files): give `security.spec.ts`'s path probe a unique
  `mkdtemp` directory instead of the fixed `out/e2e-path-probe`.
- `tests/e2e/m4-4-startup-stress.spec.ts` (opt-in) to re-run this investigation.

If it recurs: check the phase in `test-results/startup-hang-*/README.txt`. `will-finish-launching` with a
`sample` showing the main thread in `-[NSApplication runModalForWindow:]` / `NSAlert` confirms the AppKit
alert theory; anything after `ready` points at Rozgar's own start-up (the report then shows the pending
handles).
