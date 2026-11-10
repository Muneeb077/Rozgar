# M0: Tester B (security) round-1 retest

Scope: verify fixer 2's fixes (B0-B01…B06, B0-A08) against the triage decisions, then attack the new
surface (`src/main/protocol.ts`, `src/main/external-links.ts`, sender check on `app://rozgar`, dev-server
restriction, packaged lockdown, the `RozgarIpcIssues` trailer, router hardening). macOS arm64, Electron
45.3.0, fresh clone of `integration` @ 7495361, plus a packaged `--mac dir` build in the scratchpad.
Tests: `tests/security/retestB-surface.test.ts`, `tests/e2e/retestB.spec.ts`.

## Fix verification

| Bug | Result | Evidence |
|---|---|---|
| B0-B01 | verified | `setWindowOpenHandler` → deny, `will-navigate`/`will-redirect` → preventDefault. Only `app.openExternal` opens links: https, no credentials, ≤3/min (synchronous limiter, holds under 30/50 parallel calls, clock rollback does not reset it), one dialog at a time (released when the dialog rejects), dialog shows the punycode host and the same `href` that is opened. Allowlist bypasses fail (`greenhouse.io.evil.com`, `evilgreenhouse.io`, trailing dot, uppercase, Cyrillic homograph, `%2e` in the host, `\@`, `#@`, `?@`, IP literals). |
| B0-B02 | verified | Packaged build: `isPackaged`, `devTools:false`, menu has no toggleDevTools/reload roles, `openDevTools()` does nothing, `ELECTRON_RENDERER_URL` ignored (`packaged.spec.ts` 2/2 green against the packaged exe). |
| B0-B03 / B0-B04 | verified | Renderer is served from `app://rozgar/index.html`. The sender check needs the exact `app:`+`rozgar` host with no port or credentials. Install path no longer matters (bracket/tilde/`%` e2e green). |
| B0-B05 | verified | `unrecognized_keys` → at most 20 keys, each clipped to 64 chars, and the rest summarised as `(+N more)`. Path segments are clipped to 64 and the path to 200. Wire size stays bounded with 500 × 100-char keys. |
| B0-B06 | verified | Output parse is in a try. `onInternalError` is wrapped. There is an outer catch-all in `dispatch` and `.catch(internalError)` in `register`. Thrown strings, Proxies with throwing traps, null-proto rejections, Proxy results and a throwing `isTrustedSender` all end in `INTERNAL`/`FORBIDDEN_SENDER`. |
| B0-A08 | verified | Issues travel as `\nRozgarIpcIssues:<json>` and `parseIpcError` recovers them through the real preload. A hostile record key containing `\nRozgarIpcIssues:[…]` stays JSON-escaped inside the single trailer, so issues cannot be forged and the code cannot be changed. Malformed trailers degrade to "no issues". |

## Attack results on new code (no bug)
- **`app://` traversal:** `%2e%2e` (any case), `.%2e`, double-encoding (`%252e`), overlong UTF-8 (`%c0%ae`, `%e0%80%ae`, `%c0%af`), `%2f`/`%5c`, literal backslashes, NUL, trailing space/dot, `::$DATA`, 8.3 names, fullwidth-dot lookalikes, empty segments, 4–10k-char paths. Every one is refused or maps inside the root, both in Node and as Chromium actually delivers it (live `fetch`). Symlinks to a sibling `renderer-evil/` (prefix trick) and to files outside the root are refused. Symlinks that stay inside the root still work. Directories return 403/404.
- **Other hosts / forms** (`app://evil`, `app://ROZGAR`, `app://rozgar.`, `app://rozgar:99`, `app:///…`, `app:index.html`): 403. Query/fragment cannot change the file. POST/PUT/DELETE/OPTIONS return 403, HEAD returns 200 with no body. **Every response, errors included, carries the CSP and `nosniff`.**
- **Privileged flags** (`standard, secure, supportFetchAPI` only): no service worker registration, `window.open` returns null and creates no window, and remote fetch is still blocked by CSP. No `corsEnabled`/`bypassCSP`/`allowServiceWorkers`.
- **Dev server:** `localhost.`, `localhost.evil.com`, `127.0.0.1.nip.io`, `0.0.0.0`, IPv6 forms, https/ws, no port and userinfo are all ignored. A dev origin does not trust other ports or `app://`.

## B0-RB01 — `app.openExternal` lets the renderer target loopback / private / link-local hosts
- Severity: Low
- Module: src/main (src/main/external-links.ts:79, src/main/security.ts:7-13)
- Found by: tester-B (retest) · Status: fixed (cbb9b80)
- Repro: `tests/security/retestB-surface.test.ts` › "B0-RB01" (`it.fails`, 7 cases: `https://127.0.0.1:631/admin/?OP=stop-printer`, `https://localhost:631/admin`, `https://192.168.1.1/cgi-bin/reboot`, `https://169.254.169.254/…`, `https://printer.local/`, `https://2130706433/`, `https://[::1]/`).
- Expected / Actual: job and ATS links are never local, and B0-A10 already rejects these hosts in `HttpsUrlSchema` (`isPublicHostname` in `src/shared/contracts/common.ts`). So main should refuse them before any dialog. / `isSafeExternalUrl` only checks https plus no credentials. A hostile renderer gets a confirm dialog for "127.0.0.1" or "192.168.1.1", and if the user approves, the system browser sends a GET to local services with the user's cookies (browser-borne CSRF against CUPS, routers or local dev servers). It is Low because a dialog showing the bare host is still in the way. Possible fix (no contract change): in `createExternalLinkOpener`, also require `isPublicHostname(url.hostname)`.

## Notes (not bugs / hardening)
1. **Allowlist breadth = silent channel.** Allowlisted domains (and *all* their subdomains) open with no dialog, 3/min, up to 2 KB each (about 360 KB/hour). Any open redirect or OAuth `authorize?…&state=<data>` flow on `linkedin.com`, `github.com`, `indeed.com` etc. turns this into silent exfiltration. Opening `linkedin.com/in/<attacker>` also reveals the logged-in user to the attacker through "who viewed your profile". This is the triage decision working as designed. Consider narrowing to the specific job subdomains (`boards.greenhouse.io`, `jobs.lever.co`, `jobs.ashbyhq.com`, `*.myworkdayjobs.com`, …) and confirming when the URL carries a long query string.
2. **[done (cbb9b80)]** **Unparented dialog.** `confirm` uses `getFocusedWindow()`. When Rozgar is in the background the dialog is not sheet-attached, so a hostile renderer can raise a dialog about every 20 s while the user works in another app (Cancel is the default). Parent it to the sender's window instead.
3. **[done (cbb9b80): one line, capped at 500 chars]** **`FAILED` messages are passed through verbatim and unbounded.** `IpcHandlerError.message` crosses IPC unclipped. Today every message is a constant, but once a handler includes input (a filename, a URL) it could echo values or, with a `\nRozgarIpcIssues:` substring, confuse `parseIpcError`, which takes the *last* trailer. Clip the message to `IPC_MAX_ISSUE_MESSAGE` and strip `\n` in `fail()`.
4. **Limiter uses `Date.now()`.** A backwards clock step (NTP correction) locks links out until wall time catches up. This fails closed. `performance.now()` would avoid it.
5. **Dev-mode loopback.** In unpackaged runs any local process that binds the dev port first gets the bridge. Dev-only; acceptable.

## Test results (fresh clone of integration @ 7495361, before my tests)
- `npm run check`: 13 files, 1251 passed. `npm run test:security`: 6 files, 945 passed. `npm run test:e2e`: 38 passed, 2 skipped (packaged).
- Packaged `--mac dir` build: `ROZGAR_PACKAGED_EXE=… npx playwright test packaged` → 2 passed.
- New: `retestB-surface.test.ts` 100 passed + 7 expected fail (B0-RB01). `retestB.spec.ts` 6 passed.
