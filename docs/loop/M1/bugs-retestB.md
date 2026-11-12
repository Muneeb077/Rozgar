# M1 — Retest B (security) findings, round 1

Scope: Fixer 2's round-1 work (B1-B02–B05, B08, B09, B1-01, cross-host 307/308, packaged switches,
`data.wipe` confirmation, TeX disk cap + orphan sweep). Verification results are in
`bugs-testerB.md` › "Retest (round 1)".
Tests: `tests/security/m1-retestB/` and `tests/e2e/m1-retestB-packaged.spec.ts` (opt-in, needs
`ROZGAR_PACKAGED_EXE`). Open bugs are `it.fails` / `test.fail` with the bug id.

## B1-RB01 — Shared PII patterns are quadratic on digit groups (main-process freeze, cloud and log)
- Severity: Medium
- Module: src/main/log/pii.ts (`AMOUNT` / `GROUPED` salary patterns)
- Found by: retest B · Status: fixed (85c63b2)
- Repro: `tests/security/m1-retestB/redaction.test.ts` › "B1-RB01 …". At the 200K-char cap (gateway `untrustedChars`, `LongTextSchema` for job descriptions), `createPiiRedactor().redact()` and the log `createRedactor().redact()` each take **~34 s** on `'1' + ' 000'.repeat(50k)`, ~21 s on `',000'`, ~3.7 s on `'.000'` (Apple M-series). It is quadratic: each `\b` inside the run starts a match, `(?:[,\s]\d{3})+` runs to the end, and then the trailing `\s?CURRENCY_SUFFIX` / `\s?(?:CAD|…)` / `per <period>` / range `(?:-|to|à)` fails, so the run is re-scanned from every group. Four salary patterns do this (three use `AMOUNT`, the bare-range one uses `GROUPED`). `AMOUNT` existed before round 1, but the log redactor now runs the whole PII set too, and before truncating to 2000 chars (`logger.ts` `str()`), so any big string that gets logged hits it as well.
- Expected / Actual: linear (triage rule for B1-A01/B01: pathological input at the cap in < 200 ms) / a hostile job posting (Greenhouse/Lever/Ashby description, ≤ 200K) blocks the main process for tens of seconds on every cloud call or preview, up to 20 items per request. Fix: anchor the amount at the start of its run (lookbehind `(?<![\d,.\s])`, the same trick the email pattern uses), or match each digit-group run once with a linear scanner and classify it by what comes before and after.

## B1-RB02 — Redaction still leaks some natural salary/phone spellings (all or part)
- Severity: Low
- Module: src/main/log/pii.ts
- Found by: retest B · Status: fixed (85c63b2)
- Repro: `tests/security/m1-retestB/redaction.test.ts` › "B1-RB02 …" (5 cases):
  - `95 000,00 $` (Quebec format with cents) → `95 000,[REDACTED_SALARY]`: the amount is kept. `AMOUNT` allows only `.` decimals.
  - k-ranges: `95k-110k` → `[…]-110k`, `$95-110K` → `[…]-110K`, `95-110k` not masked. The upper bound leaks.
  - `0092 300 1234567` / `0033 1 23 45 67 89`: the `00` international prefix and country code stay (`0092 [REDACTED_PHONE]`), and the French national format leaks in full.
  - NANP numbers with `/` or `·` separators or 2+2 grouping (`416/555/0199`, `416·555·0199`, `416 555 01 99`).
  - `PKR 250,000`, `Rs. 250,000`, `₹12,00,000` (lakh grouping): no rule for PKR/INR.
- Expected / Actual: §4.5 / these reach Anthropic. Low: the Profile-value layer (exact stored values plus the last 7 phone digits) is the main defence for the user's own data. These are backstop misses on formats the target users (Canada, Quebec, Pakistan) really use. Adversarial spellings (combining marks, letter O for 0, `(at)`) were tested too and are not counted: the user's own data isn't hostile.

## B1-RB03 — Over-redaction strips quantified achievements and counts from tailoring input
- Severity: Low (quality; design decision needed)
- Module: src/main/log/pii.ts
- Found by: retest B · Status: fixed (85c63b2) — design: cloud masks Profile values + generic email/phone only
- Repro: `tests/security/m1-retestB/redaction.test.ts` › "B1-RB03 …". All of these become `[REDACTED_*]` before the cloud call: `reduced costs by $2M`, `handled 120k+ users`, `scaled to 100k/day`, `serving 50,000 to 100,000 requests`, `5 000 à 10 000 employés`, `4 per week`, `unit 42 tests`, `Job ID 1234567890` (10-digit IDs become phones). `$5 per hour` / `Boston, MA 02115` are also masked; that is an acceptable trade-off and isn't asserted.
- Expected / Actual: the user's salary is masked, but resume metrics and job facts reach the model / currency amounts and big counts anywhere in a resume bullet are masked. So the tailored bullets lose their numbers, or the model echoes placeholders, and the M2 grounding verifier will compare against placeholders. Partly from before round 1 (`$…`, `… per <period>`, `120k+`). Round 1 widened it with bare ranges and national-trunk phones. Suggestion: apply the salary patterns only near salary words (salary/compensation/pay/rate/rémunération/salaire/expected) or only to the Profile-derived block, and rely on the Profile values for the user's own salary.

## B1-RB04 — A secret written while the wipe runs survives the wipe
- Severity: Low
- Module: src/main/db/wipe.ts + src/main/index.ts (handler wiring)
- Found by: retest B · Status: fixed (6c407c5)
- Repro: `tests/security/m1-retestB/wipe.test.ts` › "B1-RB04 …". After the user confirms, `wipeLocalData` runs `secrets.clearAll()`, deletes userData, then awaits `keyWrapper.destroy()` (an `execFile` of `/usr/bin/security`). The relaunch is a `setImmediate` after that. All other IPC handlers (`secrets.set`, `settings.set`, …) stay registered on the closed core the whole time, so a `secrets.set` in that window writes a fresh `secrets.enc.json` into the wiped userData.
- Expected / Actual: §4.12 "clears all keychain entries" / a wrapped secret is left behind. Its OS key has just been destroyed (or `Local State` deleted on Windows), so it can't be decrypted and the next start reports "set it again". Low. Fix: when the wipe is confirmed, swap the handler map (or gate the router) so every other channel fails until restart.

## B1-RB05 — TeX disk cap misses a burst written and finished between two polls
- Severity: Low
- Module: src/main/resume/compiler.ts (disk-usage cap)
- Found by: retest B · Status: fixed (6c407c5)
- Repro: `tests/security/m1-retestB/compiler.test.ts` › "B1-RB05 …" (fake POSIX engine). The cap is only checked by the 100 ms interval while the child runs. There is no final `dirSize` after `close`, so an engine that writes past the cap and exits before the next poll gets `ok: true` (and a 200 MB burst at the default settings was stopped only after ~250 ms). Slow writers and many-file writers are killed correctly (tested).
- Expected / Actual: "kill on > 50 MB" holds for the whole run / the overshoot is bounded only by disk speed × poll interval, and a burst that finishes in time is accepted. Low: our own templates write nothing like this. Fix: one `dirSize` check after `close` (before reading the PDF), and treat exceeding it as `output_too_large`.

## B1-RB06 — Packaged build still accepts `--gpu-launcher` and `--disable-gpu-sandbox`
- Severity: Low
- Module: src/main/index.ts (`FORBIDDEN_PACKAGED_SWITCHES`)
- Found by: retest B · Status: fixed (d90c74c) — allowlist
- Repro: `tests/e2e/m1-retestB-packaged.spec.ts` (with `ROZGAR_PACKAGED_EXE`). On the fused `--mac dir` build (`/private/tmp/rozgar-m1-rb-pkg`), `--gpu-launcher=<script>` makes Rozgar **run the script** as the launcher of its GPU helper (marker file written, app starts normally). `--disable-gpu-sandbox` starts with an unsandboxed GPU process (`ps` shows the flag on the helper). `--in-process-gpu`, `--disable-site-isolation-trials`, `--ignore-certificate-errors`, `--log-net-log`, `--enable-logging --v=1` also start; they are harmless here (all app traffic is Node `https`, which pins `rejectUnauthorized: true`).
- Expected / Actual: the refusal list covers launcher/sandbox switches as note 3 intended / two more ways to weaken or hook a packaged run. A local attacker is otherwise out of scope, so Low. Add `gpu-launcher`, `renderer-cmd-prefix`, `utility-cmd-prefix`, `browser-subprocess-path`, `disable-gpu-sandbox`, `in-process-gpu`, `single-process` (the cmd-prefix/subprocess-path ones currently crash the app at start, but refusing is clearer).

## Notes (not bugs)
1. **Bypass attempts that were refused** on the packaged build: `--no-sandbox=1`, `--no-sandbox=0`, `-no-sandbox` (single dash), `-remote-debugging-port=…`, `--remote-debugging-pipe`, bare `--js-flags`, `--host-resolver-rules=` (empty). `--NO-SANDBOX` / `--no_sandbox` start, but Chromium on macOS ignores them (switch names are case-sensitive) and the renderer still runs with `--enable-sandbox`.
2. **Orphan sweep only at startup, minimum age 60 s.** (fixed 6c407c5: startup sweep has no age gate and runs before the first compile.) A crash, or a wipe (which relaunches at once) during a compile, leaves a `rozgar-tex-*` dir younger than 60 s at the next start, so it stays until the start after that. The dir is in the per-user 0700 temp dir. Consider a second sweep after `minAgeMs`. `compileTex` is not wired to IPC yet in M1, so this has no effect today.
3. **Wipe that throws after confirmation** (fixed 6c407c5: restart in `finally`.) (only `secrets.clearAll()` can, e.g. a Windows file lock): `done` stays true and `restart` is never called, so the app is left with a closed core and refuses a second wipe. Consider restarting in a `finally` once confirmed.
4. **Split numbers across `untrusted[]` items** are not recognized (each item is redacted on its own). Items are separate documents, so this is expected.
5. `RedactionRules.extraPatterns` drops a caller's `accept` hook (`src/main/llm/redact.ts`, `ensureGlobal` mapping). No caller uses it yet.
6. The keychain item name was confirmed on the packaged build: service `rozgar Safe Storage`, account `rozgar Key`, matching `keychainDestroyer()` (execFile, `shell: false`, exact `-s`/`-a`). The item created by this run was deleted afterwards.

## Retest B2 (round 2)
All Fixer-4 items above (B1-RB01–RB06, notes 2 and 3) were retested in `bugs-retestB2.md`: verified, none reopened. New findings B1-RB2-01…07 (all Low) are there.
