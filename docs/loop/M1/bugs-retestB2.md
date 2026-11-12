# M1 — Retest B2 (security) findings, round 2

Scope: Fixer 4's round-2 work: B1-RB01–RB06 and RetestB notes 2/3 (`src/main/log/pii.ts`, `src/main/llm/redact.ts`,
`src/main/db/wipe.ts`, `src/main/launch-switches.ts`, `src/main/index.ts`, `src/main/secrets/store.ts`,
`src/main/resume/compiler.ts`). Data-in modules are out of scope (other tester).
Tests: `tests/security/m1-retestB2/` and `tests/e2e/m1-retestB2-packaged.spec.ts` (opt-in, `ROZGAR_PACKAGED_EXE`; run
against a fused `--mac dir` build in `/private/tmp/rozgar-m1-rb2-pkg`, each launch with a temporary
`--user-data-dir`; the `rozgar Safe Storage` keychain item the runs created was deleted). Open bugs are
`it.fails` / `test.fail` with the bug id.

## Verification of Fixer 4

| Item | Result |
|---|---|
| B1-RB01 linear scanner | **verified.** 26 more pathological shapes (lakh chains, `+1 ` runs, `1k-`, `$1 to `, email label chains, `(0`, `95K110K`, Arabic-Indic digits, …) at 200K chars: every redactor (cloud, cloud+Profile, `leftovers`, log) < 120 ms here. |
| B1-RB02 spellings | **verified** (the retest B cases pass; also `$95,000.00`, `95'000`, `$0.095M`, `$95.0K`, `110 k$`, `95K–110K CAD`, `45$/h`). Remaining misses are B1-RB2-02. |
| B1-RB03 design | **verified** as designed: `$2M`, `120k+ users`, `100,000 requests`, versions (`v12.4.1`, `2.10.3.4567`), job IDs (`1234567890`, `R-2025-0199`), IPs, coordinates, ISO/European dates, `2019 - 2023`, `$120,000 - $140,000 CAD` reach the model. Over-redaction is now **occasional, not systematic**: the generic phone patterns still catch some employer ranges, resume date ranges and counts (B1-RB2-01), and exact Profile-amount matching masks coincidences such as `110,000 users` when 110,000 is the Profile max (accepted trade-off). |
| B1-RB04 wipe gate | **verified.** Gate is set synchronously before the dialog; handlers registered after `gateHandlers()` are gated (looked up per call); unknown / `__proto__` channels never reach a handler; a `secrets.set` already in flight (slow wrap) is refused by the sealed store and the wipe waits for it; a throwing dialog lifts the gate; a second wipe while the dialog is open keeps it. Gap: B1-RB2-06. |
| B1-RB05 final disk check | **verified.** Burst + exit before the first poll, a 100 MB sparse file and 8 dirs × 512 KB right before exit are all `output_too_large`; exactly-under-cap is accepted. |
| B1-RB06 allowlist | **verified** on the packaged build (58 packaged tests pass): `--user-data-dir=` (empty), `--user-data-dir <path>` (two args), `-user-data-dir=`, `-psn_` variants (`-psn_0_1x`, `-psn_0_1=…`, `-psn_0_`, `--psn_0_1`, embedded newline/space), switch after a positional arg are refused; a path with `=` works; a newline-smuggled `--gpu-launcher` inside the `--user-data-dir` value never runs; `—`, `−−`, `－－`, `‐‐` and `/` prefixes are inert on macOS (launcher never ran). `NODE_OPTIONS`, `ELECTRON_RUN_AS_NODE` and `NODE_EXTRA_CA_CERTS` are ignored. Env-var gaps: B1-RB2-05 (outside the switch fix itself). Windows `/` handling checked at unit level only. |
| Note 2 startup sweep | **verified** within one process: a compile started during the sweep waits and is not swept (200 orphans removed); a sweep during a running compile skips the live dir; 8 compiles racing 4 sweeps all succeed. Cross-process gap: B1-RB2-07. |
| Note 3 restart once confirmed | **verified** for a throwing `wipe()`. Gap for a throwing `close()`: B1-RB2-06. |

None reopened.

## B1-RB2-01 — Cloud phone patterns still mask employer salary ranges, resume date ranges and some counts
- Severity: Low
- Module: src/main/log/pii.ts (`PHONE_PATTERNS`)
- Found by: retest B2 · Status: fixed (f6d859a)
- Repro: `tests/security/m1-retestB2/redaction.test.ts` › "B1-RB2-01 …" (no Profile rules):
  - Indian-mobile pattern `[6-9]\d{4}[\s-]\d{5}`: `Salary: $65000-70000` → `$[REDACTED_PHONE]`, `65000-75000 CAD`, `90000-95000 per year`. Any 5-digit–5-digit range starting with 6–9.
  - Trunk-0 national pattern: `05/2019 - 06/21`, `01.2020 - 03.22` (10 digits) → phone.
  - NANP with `/` or space separators: `100/200/1000 rps`, `200 300 4000 tokens`; international: `+15 000 000 users`.
  - With the Profile salary: the range connector joins the Profile amount to the next number, so `grew ARR from $95k to $3M` loses `$3M`.
- Expected / Actual: §4.5 "employer salary ranges in job text are deliberately left intact", metrics/dates reach the model / these become placeholders (and the M2 grounding verifier sees placeholders for dates). Fix ideas: Indian mobile only with a `+91`/`0` prefix or when it matches the Profile phone; refuse trunk-0 matches where a group looks like a month/year (`0[1-9]|1[0-2]` followed by a 2/4-digit year); for a range, mask only the end that matches the Profile amount unless both ends are amounts of the same shape.

## B1-RB2-02 — Profile salary still leaks in a few natural spellings
- Severity: Low
- Module: src/main/log/pii.ts (`findSalarySpans` with `amounts`)
- Found by: retest B2 · Status: fixed (f6d859a)
- Repro: `redaction.test.ts` › "B1-RB2-02 …" (Profile 95,000–110,000; hourly 45–55):
  - words / "thousand": `ninety-five thousand`, `expecting 95 - 110 thousand`, `between $95 and $110 thousand`;
  - a bare hourly range with no currency/period: `expecting 45 to 55`;
  - glued k-amounts `95K110K`: `95K` is kept (the `k` is followed by a digit, so it is not read as a multiplier) and, once `110K` is masked, `leftovers()` sees `95K[` and the gateway refuses the call (`redaction_failed`).
- Expected / Actual: §4.5 "salary expectation (in every common spelling)" / these reach the model (or the glued form blocks the call). Low: the user writes their own resume; `thousand` and number words are the realistic ones. Fix: treat `thousand`/`grand` as `k`, and a small number in a range whose other end matches as the same unit; optional words-to-number for `<tens>-<units> thousand`.

## B1-RB2-03 — A Profile value that is a substring of a redaction tag makes every redacted request fail
- Severity: Low
- Module: src/main/llm/redact.ts (`TAG`, `valuePattern`, `leftovers`)
- Found by: retest B2 · Status: fixed (f6d859a)
- Repro: `redaction.test.ts` › "B1-RB2-03 …". `createPiiRedactor({ sensitiveValues: ['Reda'] })` on `Contact Reda at a@b.com` → `Contact [REDACTED_PERSONAL] at [REDACTED_EMAIL]`, then `leftovers()` returns `['reda']` (found inside the tags), so `previewRequest`/`run` throw `redaction_failed` for **any** request that had anything redacted. Same for `Sonal` (in `PERSONAL`), `Acted`, `Dact`, `Pers`, `Mail`, `Phon`, `Alary`… Values of 4+ chars also match inside earlier tags during `redact` (later rules rewrite `[REDACTED_…]`).
- Expected / Actual: redaction succeeds / cloud AI is unusable for a user whose first name is Reda or Sonal (real names) once M2 passes names/address parts as `sensitiveValues`. Fix: neutral placeholders that contain no letters a value can match (e.g. `⟦1⟧`), or strip tags before `leftovers()` and match values only outside tags.

## B1-RB2-04 — Profile values only match their exact whitespace layout
- Severity: Low
- Module: src/main/llm/redact.ts (`valuePattern`, `phoneDigitsPattern`)
- Found by: retest B2 · Status: fixed (f6d859a)
- Repro: `redaction.test.ts` › "B1-RB2-04 …": stored `M5V 2T6` → text `M5V2T6` / `M5V-2T6` passes (the pattern needs `\s+` where the value has a space, and nothing where it has none; `leftovers` has the same blind spot). A phone stored as `416-555-0199 ext. 12` is not "phone-shaped", so the digit-run layer is off and `4165550199` passes (the generic layer needs separators).
- Expected / Actual: the user's own values are removed in any spelling / spacing variants leak. Fix: compare values with all whitespace/hyphens optional between alphanumeric runs (`M5V[\s-]?2T6`); strip an extension before deciding a value is phone-shaped.
- Note for M2 (not a bug yet): no production code calls `createLlmGateway` with `getRedactionRules` in M1, so today the cloud masks only generic email/phone. When M2 wires it: the Profile has no street address (only city/province), and passing a city (`Toronto`) masks it in every job posting (`Toronto-based` → `[REDACTED_PERSONAL]-based`); enum values (`other`, `man`, `yes`) must be passed as the human phrases the user would write, never raw enum words.

## B1-RB2-05 — Environment variables still change a packaged build's behaviour without a switch
- Severity: Low
- Module: build/after-pack.cjs (signature), src/main/index.ts (startup checks)
- Found by: retest B2 · Status: fixed (b87b40b)
- Repro: `tests/e2e/m1-retestB2-packaged.spec.ts` (with `ROZGAR_PACKAGED_EXE`), the `test.fail` cases, confirmed by hand:
  - `DYLD_INSERT_LIBRARIES=<dylib>`: the dylib's constructor ran in the main process and the helpers (marker written 4 times; app started normally). `electron-builder.yml` has `hardenedRuntime: true`, but `identity: null` skips signing and `after-pack.cjs` re-signs ad hoc **without** `--options runtime` (`codesign -dv` → `flags=0x2(adhoc)`), so dyld honours `DYLD_*`. Injected code runs inside the binary the keychain item trusts.
  - `ELECTRON_ENABLE_LOGGING=1` / `ELECTRON_LOG_FILE=<path>`: Chromium logging on and the file created, the env form of the refused `--enable-logging`.
  - `NODE_V8_COVERAGE=<dir>`: a coverage JSON of the main process is written on exit.
  - Ignored (good): `NODE_OPTIONS`, `ELECTRON_RUN_AS_NODE`, `NODE_EXTRA_CA_CERTS` (no "extra certs" warning).
- Expected / Actual: the same "no way to hook or weaken a packaged run" intent as B1-RB06 / the env forms are honoured. Low: needs control of the launch environment (local attacker, out of scope §2), same class as B1-RB06. Fix: ad-hoc sign with `--options runtime` plus the entitlements Electron's V8 needs (`allow-jit`, `allow-unsigned-executable-memory`), or ensure the real signing config keeps the hardened runtime; at startup of a packaged build refuse (or unset before Chromium reads them, if possible) `ELECTRON_ENABLE_LOGGING`, `ELECTRON_LOG_FILE`, `ELECTRON_ENABLE_STACK_DUMPING`, `NODE_V8_COVERAGE`, `NODE_DEBUG`.

## B1-RB2-06 — A `close()` that throws after the wipe was confirmed leaves the app stuck, gated, with no restart
- Severity: Low
- Module: src/main/db/wipe.ts (`createWipeHandler`)
- Found by: retest B2 · Status: fixed (e2da5f4)
- Repro: `tests/security/m1-retestB2/wipe-gate.test.ts` › "B1-RB2-06 …". `done = true`, then `deps.close()` throws (better-sqlite3 `close()` throws while a statement is executing, e.g. an iterator). The `finally { restart() }` only wraps `wipe()`, so: no restart, the gate stays engaged (every channel answers "Rozgar is resetting"), and a second wipe is refused ("already in progress"). The user has to force-quit; nothing was deleted.
- Expected / Actual: RetestB note 3 "once confirmed, always restart" / stuck app. Fix: put `close()` and `clearSession()` inside the same `try … finally { restart() }` (and maybe a timeout around `clearSession`, which could hang).

## B1-RB2-07 — The startup TeX sweep of a second Rozgar process deletes another instance's live compile dir
- Severity: Low
- Module: src/main/resume/compiler.ts (`startStartupTexSweep`)
- Found by: retest B2 · Status: fixed (ca74790)
- Repro: `tests/security/m1-retestB2/compiler.test.ts` › "B1-RB2-07 …" (two module instances = two processes). Instance A compiles; instance B starts and sweeps every `rozgar-tex-*` of the user with no age gate; `activeDirs` only knows A's own dirs, so A's live dir is removed and A's compile fails (`no_output`). The single-instance lock is per `--user-data-dir`, so two instances can run (the allowed `--user-data-dir`, or dev next to an installed build).
- Expected / Actual: note 2's assumption "no compile can be using it yet" holds per process, not per user / a concurrent instance's compile is destroyed. Low: `compileTex` is not wired to IPC in M1 and two instances are unusual. Fix: keep the age gate for dirs another live process could own (e.g. a lock file / PID in the dir, or include the userData hash in the prefix and only sweep own-prefix dirs without the age gate).

## Notes (not bugs)
1. **Perf assertions under load.** (fixed f618364, 3cb3e8f, 896942c: `tests/helpers/perf.ts`) One full `npm run test:security` run failed `m1-retestB/redaction.test.ts` › "B1-RB01 every pathological shape …" (a wall-clock < 200 ms check, run while all suites run in parallel); it passed alone (2×) and in the next full run. Same family as B1-05; consider measuring the median of a few runs or comparing against a linear baseline instead of a fixed wall-clock bound.
2. `--user-data-dir=<path>` accepts any non-empty value, including one starting with `--` or holding a newline; Chromium takes it as one path (tested: smuggled `--gpu-launcher` never ran). Pointing it at another user's folder just fails to open (0700); the keys stay keychain-wrapped.
3. Disk check: a TeX run cannot `chmod` (no shell escape), so the "unreadable subdir hides bytes from `dirSize`" case is not reachable from a template and was not counted.
