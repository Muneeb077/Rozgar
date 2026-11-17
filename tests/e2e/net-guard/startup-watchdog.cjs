/**
 * B2-FA04 e2e startup diagnostics, Electron main side. Preloaded with `electron -r` (after the net
 * guard) by `tests/e2e/net-guard.ts` for every app launch, only when `ROZGAR_E2E_DIAG_DIR` is set.
 *
 * - Writes one line per start-up phase to `<dir>/phases.jsonl` (preload, will-finish-launching,
 *   ready, first BrowserWindow / WebContents, did-finish-load, before-quit, will-quit), so a launch
 *   that never opens its window shows where it stopped.
 * - Arms Node's diagnostic report on SIGUSR2 (`process.report`, written to `<dir>`): the launcher's
 *   watchdog sends the signal on a hang and gets the JS stack, the native stack and the libuv handles
 *   (pending timers, sockets, child processes) without `--inspect`.
 *   The report is written from main's event loop, so it needs an idle loop (an `await` that never
 *   settles); a busy JS thread is covered by the launcher's macOS `sample` (native stacks) instead.
 * - Self-test switches (the watchdog's own spec only), both reproduce "no window, no quit":
 *   `ROZGAR_E2E_TEST_HANG=busy` blocks main's JS thread on `ready`; `ROZGAR_E2E_TEST_HANG=await`
 *   makes `app.whenReady()` never settle (main idles, as with a stalled await); `exit` never finishes
 *   exiting after the `exit` phase (slow native teardown).
 *
 * Unpackaged runs only; never changes app behaviour otherwise.
 */
/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS preload for `electron -r` */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const DIR = process.env.ROZGAR_E2E_DIAG_DIR;
const MARK = Symbol.for('rozgar.e2e.startupWatchdog');

if (DIR && process.type === 'browser' && !globalThis[MARK]) {
  globalThis[MARK] = true;
  const t0 = Date.now();
  const phase = (name, extra) => {
    try {
      fs.appendFileSync(
        path.join(DIR, 'phases.jsonl'),
        `${JSON.stringify({ at: new Date().toISOString(), ms: Date.now() - t0, pid: process.pid, phase: name, ...extra })}\n`,
      );
    } catch {
      // Diagnostics must never break the app under test.
    }
  };
  try {
    fs.mkdirSync(DIR, { recursive: true });
    if (process.report) {
      process.report.directory = DIR;
      process.report.filename = `report-${process.pid}.json`;
      process.report.signal = 'SIGUSR2';
      process.report.reportOnSignal = true;
    }
  } catch {
    // Older runtimes: the phases and the external `sample` still help.
  }
  phase('preload', { report: !!process.report });
  try {
    const { app } = require('electron');
    if (process.env.ROZGAR_E2E_TEST_HANG === 'await') {
      phase('test-hang');
      app.whenReady = () => new Promise(() => undefined);
    }
    app.on('will-finish-launching', () => phase('will-finish-launching'));
    app.on('ready', () => {
      phase('ready');
      if (process.env.ROZGAR_E2E_TEST_HANG === 'busy') {
        phase('test-hang');
        // Self-test only: a busy main thread (no window, no quit).
        for (;;) {
          /* hang */
        }
      }
    });
    app.once('browser-window-created', () => phase('browser-window-created'));
    app.once('web-contents-created', (_e, wc) => {
      phase('web-contents-created');
      wc.once('did-finish-load', () => phase('did-finish-load'));
      wc.once('did-fail-load', (_ev, code) => phase('did-fail-load', { code }));
    });
    app.once('before-quit', () => phase('before-quit'));
    app.once('will-quit', () => phase('will-quit'));
    process.once('exit', (code) => phase('exit', { code }));
    if (process.env.ROZGAR_E2E_TEST_HANG === 'exit') {
      // Self-test only: the process never finishes exiting after main's JS is done.
      process.once('exit', () => {
        for (;;) {
          /* hang */
        }
      });
    }
  } catch (err) {
    phase('electron-unavailable', { error: String(err) });
  }
}
