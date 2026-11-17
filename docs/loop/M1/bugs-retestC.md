# M1 — Retest C (final, before the M1 hand-off)

Scope: round-3 fixes by Fixer 5 (B1-RB2-01…07, B1-05, the perf helper) and Fixer 6 (tracker re-pack B1-B06 /
B1-RA2-01, B1-RA2-02…07, B1-RA01, B1-07). B1-06 (TeX flake) is being fixed by another agent and was not tested.
Tests: `tests/security/m1-retestC/retestC.test.ts` (open bugs are `it.fails` with the id). Packaged checks ran
against a fused, hardened `--mac dir --arm64` build in `/private/tmp/rozgar-m1-rc-pkg`. Every launch spawned the
binary directly with a temporary `--user-data-dir` (never Finder / `open`). The `rozgar Safe Storage` keychain
item the runs created was deleted.

## Verification

| Item | Result |
|---|---|
| B1-B06 / B1-RA2-01 re-pack | **verified, with two gaps (B1-RC01, B1-RC02, both Medium; layer 2 contains both).** ExcelJS only ever gets the canonical buffer. Checked: UTF-8 BOMs on every part, `&amp;`/`&quot;`/`&lt;`, numeric character references and non-ASCII text load to the same model as the original and survive an append. A namespace-prefixed sheet (`<x:worksheet>`, OpenXML-SDK style) is `corrupt`: it is backed up and never overwritten. CDATA is ignored by ExcelJS's SAX adapter in the original and in the re-pack alike, so the two agree. The guard over-counts CDATA, which is the safe direction. Attribute rebuilds keep raw escapes and pick the quote by content. Rich text in user columns survives an append. Gaps: entity-encoded / non-canonical shared-string references skip the reference budget (B1-RC01), and `<col>` spans are not charged (B1-RC02). |
| Lossy save | **verified.** Comment workbook: the original is backed up byte-for-byte as `Tracker.backup-<date>.xlsx`, `content_dropped` is raised once, and the next save gives no warning. A normal Excel-styled tracker (Fixer 6's realistic fixture) loses nothing. |
| 20,000-row tracker | **verified.** About 1 MB on disk. Re-pack 0.9 s, `readStatuses` 1.8 s, `appendApplied` 3.3 s (under suite load; the worker timeout is 30 s). |
| B1-RA2-02 caps | verified by the suite, but see B1-RC01 for the reference budget. |
| B1-RA2-03 / 04, RA01, RA2-05…07, B1-07 | verified by the suite. Spot checks: ZWNJ in Persian, ZWJ in Sinhala and in emoji kept, ZWJ/ZWNJ in Latin stripped; an ordinary 1,000-rule robots.txt serves 1,000 links without exhausting the budget. |
| B1-RB2-01…04 redaction | **verified, with gaps (B1-RC03 Medium, B1-RC04 Low).** About 120 spellings fuzzed for a Profile with name, email, phone, salary, work-auth and self-described gender. All common phone, email, salary and work-auth spellings are masked: fullwidth and Arabic-Indic digits, NBSP and zero-width separators, `tel:`, `00` prefixes, number words, `CA$`, `€`, `$0.095M`. Through the gateway with a mock Claude provider, none of these reaches the transport. `Toronto`, `$2M`, `120k+ users`, `$120,000 - $140,000 CAD` and job IDs do reach it. `buildRedactionRules` passes exactly first, last and full name, email, phone, the work-auth phrase, a 4+ char self-described gender and the salary. It never passes city, province or enum words. 34 common first names (incl. 2-letter `Le`, `Do`, `An`, `Ma`, `Li`, `Ai`, `It`, `Is`) cause no `redaction_failed`. Gaps: a name of 4+ letters is masked inside ordinary words (B1-RC03); a few rarer separators and phrasings leak (B1-RC04). |
| B1-RB2-05 hardened runtime + env | **verified on the packaged build.** `codesign -dv` shows `flags=0x10002(adhoc,runtime)` on the app, all four helpers and Electron Framework, and `--verify --deep --strict` passes. Entitlements: allow-jit, allow-unsigned-executable-memory, disable-library-validation (no allow-dyld-environment-variables). A constructor dylib injected with `DYLD_INSERT_LIBRARIES` runs in a control binary but in no Rozgar process, also with `DYLD_LIBRARY_PATH`, `DYLD_FALLBACK_LIBRARY_PATH` and `DYLD_FRAMEWORK_PATH` set, and the app starts normally. Every `FORBIDDEN_PACKAGED_ENV` variable exits 1 with the log line. `NODE_OPTIONS=--require …`, `NODE_EXTRA_CA_CERTS`, `CHROME_LOG_FILE` and `NODE_ICU_DATA` are ignored. All 63 packaged e2e tests pass (`packaged`, `m1-retestB-packaged`, `m1-retestB2-packaged`). Gap: `NODE_COMPILE_CACHE` (B1-RC05). |
| B1-RB06 switch allowlist | verified again by the packaged specs (all refused switches exit 1; `-psn_*` and `--updated` start). |
| B1-RB2-06 | **verified** by review: everything after confirmation, including `log.warn` and `close()`, sits in one `try/finally { restart() }`. The gate is wired in `index.ts` (`gateHandlers` + `gate: wipeGate`). |
| B1-RB2-07 TeX namespacing | covered by the suite only (the module is being changed for B1-06). |
| B1-05 / RB01 timing helper | verified: no timing flake in 3 `check` + 2 `test:security` runs (one concurrent). See the final report. |

None reopened.

## B1-RC01 — Shared-string references the guard doesn't recognise skip the reference budget
- Severity: Medium
- Module: src/main/tracker/zip-guard.ts (`sheetHandler`)
- Found by: retest C · Status: fixed (cf526ed, f73b471)
- Repro: `tests/security/m1-retestC/retestC.test.ts` › "B1-RC01 …": one 250-run shared string referenced by 5,000 cells.
  With `t="s"` / `<v>0</v>` it is refused (1.25 M runs > 1 M). With `t="&#115;"`, `<v>&#48;</v>`, `<v>00000000</v>` or
  `<v>0.0</v>` it re-packs `ok`, and ExcelJS loads every cell as the 250-run rich string.
- Expected / Actual: the guard charges every cell ExcelJS reads as a shared-string reference / the guard compares the
  *raw* `t` attribute with `'s'` (ExcelJS sees the decoded value) and accepts only `^\s*[0-9]{1,7}\s*$` as an index
  (ExcelJS uses `parseInt`). Other shapes charge 1 run. This is the guard/parser disagreement class B1-B06 was about,
  and it defeats the B1-RA2-02 reference budget. Through the service, 98 k such cells × a 32 K-char, 256-run string read
  in 1.3 s and appended in 12.8 s. At the 500 k cell cap that runs into the worker's 30 s timeout, so layer 2 contains it.
- Fix hint: decode `t` with `textOf` before comparing. Charge a reference for any `<v>` text whose leading digits parse
  (`parseInt` semantics), or simply rewrite `<c t>` and the `<v>` index canonically during the re-pack.

## B1-RC02 — `<col min max>` spans are not charged; ExcelJS creates one Column object per spanned column
- Severity: Medium
- Module: src/main/tracker/zip-guard.ts (`sheetHandler`, `case 'col'`)
- Found by: retest C · Status: fixed (cf526ed)
- Repro: `tests/security/m1-retestC/retestC.test.ts` › "B1-RC02 …": 400 sheets, each only `<cols><col min="1" max="16384"/></cols>`
  (about 110 KB zip). Re-pack is `ok`. ExcelJS `Column.fromModel` materializes 6.5 M columns, about 1.1 GB of heap and 0.8 s.
  With 1,000 sheets the worker watchdog fires and the service returns `too_large`. Main survives, but process RSS reached
  about 1.25 GB because worker threads share the process (B1-04).
- Expected / Actual: column spans count against a budget (e.g. Σ(max − min + 1) over all sheets ≤ `maxColumns` × sheets,
  or ≤ a few thousand) / only the number of `<col>` elements per sheet is capped (16,384), and `min`/`max` are only
  range-checked. Other uncharged repeated elements (`<brk>`, `<hyperlink>` with `location`, conditional-format rules) are
  bounded only by the 100 MB inflated budget. A generic per-part element cap like the one on `styles.xml` would close
  the class.

## B1-RC03 — A Profile name of 4+ letters is masked inside ordinary words in cloud requests
- Severity: Medium
- Module: src/main/llm/redact.ts (`valuePattern`)
- Found by: retest C · Status: fixed (bb07403)
- Repro: `tests/security/m1-retestC/retestC.test.ts` › "B1-RC03 …". Profile `Will Tran`: `"You will transfer and translate"` →
  `"You [REDACTED_PERSONAL] [REDACTED_PERSONAL]sfer and [REDACTED_PERSONAL]slate"`. The same happens to `Mark` → *marketing*,
  `Chen` → *kitchen*, `King` → *working*/*looking*, and also `Hall`, `Ward`, `Park`, `Long`, `Chan`, `Rich`, `Grace`. It hits the
  system prompt, the resume and the job text (case-insensitive).
- Expected / Actual: letter-only values match on Unicode letter boundaries (as values < 4 chars already do), keeping the
  glued full-name variant (`WillTran`) / values ≥ 4 chars match anywhere. No privacy impact (it over-masks), and no
  `redaction_failed`. But for many common names, scoring and tailoring get visibly mangled job and resume text.
  Fix before M2 wires `buildRequest`.

## B1-RC04 — Rarer spellings of the user's own phone / salary / work-auth reach the cloud
- Severity: Low
- Module: src/main/llm/redact.ts (`phoneDigitsPattern`), src/main/log/pii.ts (salary spans), src/main/llm/redaction-rules.ts
- Found by: retest C · Status: fixed (bb07403)
- Repro: `tests/security/m1-retestC/retestC.test.ts` › "B1-RC04 …": phone with `_`, `•` (also spaced ` • `), `|`, `~`, `*`
  separators; `permanent residency`; `95kCAD`; `95/110k` (keeps `95`); `one-hundred-ten-thousand`. Obfuscated emails
  (`x at example dot com`) also keep the domain (only the name parts are masked).
- Expected / Actual: the profile phone matches with any run of up to 3 non-alphanumeric characters between digits, and
  work-auth phrases also match `residency` / `PR` where unambiguous / these leak. Resumes use `•` and `|` as separators,
  but rarely *inside* a phone number. Defense in depth only: the cloud is the user's own provider.

## B1-RC05 — `NODE_COMPILE_CACHE` is honoured by the packaged main process
- Severity: Medium
- Module: src/main/launch-switches.ts (`FORBIDDEN_PACKAGED_ENV`)
- Found by: retest C · Status: fixed (bb07403, 8448115; residual: a pre-planted crafted compile-cache entry is read before app code runs, see NOTES-security-core.md)
- Repro: the fused, hardened build, launched with `NODE_COMPILE_CACHE=/private/tmp/x --user-data-dir=<tmp>`, starts and
  writes 112 V8 code-cache entries there, including a 183 KB entry for `app.asar/out/main/index.js`. On the next start the
  entry is reused (mtime unchanged). After 64 random bytes were written into it, the app rejected it and rewrote it.
  So main's bytecode is loaded from a directory chosen by an environment variable, outside the asar integrity
  check. Unit check: `tests/security/m1-retestC/retestC.test.ts` › "B1-RC05 …".
- Expected / Actual: refused like the other `NODE_*` variables (exit 1) / honoured. Same threat model as `NODE_OPTIONS`
  (fuse) and B1-RB2-05: someone who can set the user's launch environment could plant crafted bytecode (Node checks a
  CRC, and V8 checks only source length and flags). Fix: add `NODE_COMPILE_CACHE` to `FORBIDDEN_PACKAGED_ENV` (or delete it
  before any module load, if Node reads it lazily), and keep `NODE_DISABLE_COMPILE_CACHE` harmless.
