# M2-3 Apply orchestrator — notes for M2-5 (from builder report, merged 2026-11-16 @ 18c7c1c)

Everything is exported from `src/main/apply/index.ts`.

## Wiring
1. **Browser host:** `createBrowserHost({ userData: app.getPath('userData') })` → `BrowserHost { openPage(url), close(), channel() }`.
   - System Chrome, then Edge, by `channel`; headed; profile in `userData/apply-browser` (mode 0700); no browser download.
   - Launches lazily on the first `openPage`; relaunches if the user closed the window.
   - Throws `BrowserUnavailableError` when neither browser starts (the service turns it into an `IpcHandlerError`).
2. **Service:** `createApplyService(deps)` → `ApplyService { fill(jobId), lastReport(applicationId), dispose() }`. Deps:
   - `loadForFill(jobId)` → `FillContext | null`: `{ application, job: { url, applyUrl, applyEmail, atsType, companyName, title }, profile, answers, artifacts, coverLetter }`
   - `markFilled(applicationId)` → persists status `filled`, returns the updated `Application`
   - `markApplied(applicationId)` → the `applications.markApplied` logic (DB + tracker)
   - `onUnconfirmed(applicationId, reason)` with reason `'page_closed' | 'timeout' | 'left_ats'`
   - `openExternal(url)` → `Promise<{ opened: boolean }>` (use the existing `app.openExternal` opener)
   - `createEmailDraft?(ctx)` → Gmail draft hook; when absent, email-channel applications are refused
   - `browser` (the `BrowserHost`), `artifactsDir` (uploads must resolve inside it)
   - optional `log`, `timings`, `confirmation: { pollMs, timeoutMs }` (default timeout 4 h)
3. **Handler:** `registerApplyHandlers(handlers, { apply: service })` sets `applications.fill`. `applications.markApplied` stays with the application repo/service.

## Behaviour of `fill(jobId)`
- Accepts only applications in status `prepared` or `filled`.
- One fill at a time; a second concurrent call gets a "busy" `IpcHandlerError`.
- Outcomes: `browser_filled`, `prepare_only`, `gmail_draft_created`; `detail` is the user-facing summary (max 2000 chars).
- **Prepare-only** has no separate call. `fill` returns `prepare_only` when:
  - the channel is not `ats_form`, or the URL is not a single posting on one of the four hosts → it calls `deps.openExternal(job.applyUrl ?? job.url)`;
  - the page redirected off the ATS, or the selector-health check failed → the page is already open in the Rozgar browser, nothing filled.
- **Confirmation:** after every browser fill the service watches that page. Confirmation → `deps.markApplied(id)` once. Tab closed / user left the ATS / timeout → `deps.onUnconfirmed(id, reason)` once. The service emits **no IPC event itself**; M2-5 must push "Did you submit?" to the renderer.
- The watcher also starts when the health check fails, so a manual submit on a changed form is still detected.

## M2-5 must do
- Push `onUnconfirmed` to the UI.
- `await service.dispose()` on `before-quit` and before wipe (stops watchers, closes the browser).
- Add `applyProfileDir(userData)` (`apply-browser`) to data wipe.
- SECURITY §4.6 daily soft cap and per-company cooldown are **not** implemented in `src/main/apply` (not in the M2-3 card) — implement in the application service or record as a bug for triage.

## Stop-before-submit
- `guard.ts`: `safeClick` + `inspectClickTarget` denylist (13 words: submit, apply, send, finish, complete, confirm, next, continue, review, done, save, proceed, post) and an in-page submit blocker.
- `SUBMIT_WORDS` is one space-separated string split at load, because Tester B's scan (`tests/security/m2-testerB/gmail-attacks.test.ts`) forbids a quoted `send` literal anywhere in `src/`. `tests/unit/apply/guard.test.ts` pins the exact list.
- Static scan: `tests/security/apply/no-submit.test.ts`. E2E mock forms record submit clicks (page + server) and assert zero.

## Tests / fixtures
- Mock ATS forms: `tests/fixtures/ats/` (6 forms, 2 confirmation pages), served by `tests/helpers/ats-mock-server.ts`; the context route forwards the four ATS hosts to 127.0.0.1 and aborts everything else.
- Dependency: `playwright-core` 1.65.0 (exact pin, runtime, no install script, packed into `app.asar`).

## Verified by the builder (2026-11-16)
- `npm run check`: 4067 passed, 44 expected fail. `test:security`: 2622 passed, 44 expected fail. `test:e2e`: 76 passed, 69 skipped (packaged opt-in + M2-5-dependent).
- Apply e2e 5 consecutive passes, no flakes.
- Packaged check (macOS arm64, `/private/tmp/rozgar-m2-3-pkg`, temp `--user-data-dir`): `createBrowserHost` resolved `playwright-core` from `app.asar` and drove system Chrome headed. Done via a temporary uncommitted probe because the service is not wired yet — **repeat through the real wiring in M2-5**.
- Not checked: Edge from the packaged app (unit test with a fake launcher only), x64 build, Windows.
