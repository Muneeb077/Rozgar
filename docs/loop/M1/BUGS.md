# M1 — Bug ledger

## B1-01 — No setting for the Claude model per task
- Severity: Low
- Module: src/shared/contracts/settings.ts
- Found by: orchestrator (M1-4 builder request) · Status: fixed (d25e25d)
- Repro: `AiSettings` has no model field; models are hard-coded defaults.
- Expected / Actual: `ai.claudeModelByTask` (partial record LlmTask → model id, validated against a known-models list) / missing. **Contract change approved; fix in M1 fix round.**

## B1-02 — pdf.js runs in-process, not in a worker
- Severity: Low · Module: src/main/resume/pdf-text.ts · Found by: orchestrator (M1-3 report) · Status: deferred to M3 (needs electron-vite worker config at wiring time)
- SECURITY §4.8 asks for a worker. Caps, no eval, no fonts/network are in place; PDFs are self-compiled.

## B1-03 — `@napi-rs/canvas` (optional pdf.js dep) would be packaged
- Severity: Low · Module: electron-builder.yml · Status: deferred to M4 packaging (exclude `@napi-rs/canvas*`, verify text extraction still works packaged).

Orchestrator decision: M1-3's edit to `tests/security/supply-chain.test.ts` (allow `pdfjs-dist`, assert canvas packages optional with no install scripts) is **approved**.

---
# Round 1 triage (orchestrator)
Details: `bugs-testerA.md` (B1-A01…A08), `bugs-testerB.md` (B1-B01…B09). **All approved.** No Critical; 1 High (B1-A01).

| Bug | Decision |
|---|---|
| B1-A01 (High), A02, A08, B01 | All parsers on untrusted input must be linear-time. Replace the offending regexes with linear scanners; robots: compile rules once, match each link in O(len(link) + rules). Add a perf test per fix (pathological input at the cap finishes < 200 ms). |
| B1-A03 | Dedupe/name key ignores common legal suffixes (Inc, Inc., Ltd, Limited, Corp, Corporation, LLC, LLP, ULC, Co, Company, Ltée, Ltd/Ltée, Incorporated, Technologies?—no: only legal forms) — apply in the *dedupe hash* only; do not change the frozen `companyNameKey` contract. |
| B1-A04 | "Remote US/Canada" (and similar multi-country remote incl. Canada) → `remote_ca`. |
| B1-A05 | Ingestion emits one child bullet (`.b1`) per supplementary project from its description/summary (≤ 300 chars, cleaned); README excerpt stays in the parent `text` as source material for tailoring (not rendered). Renderer unchanged. |
| B1-A06 | `readTextFileCapped` opens with `O_NONBLOCK` / checks `isFile()` on the opened handle before reading; FIFOs/sockets/devices rejected. |
| B1-A07 | Ingestion cleaning also strips Unicode tag chars (U+E0000–E007F), variation selectors, private-use, and other format chars (Cf) except ZWJ inside emoji is irrelevant — strip all Cf. |
| B1-B02 | Repair message contains only fixed text + our own schema paths that exist in the schema; model-chosen key names never quoted. |
| B1-B03 | Cloud redaction: normalize (NFKC, unicode digits → ASCII, all dash variants/NBSP/ZW chars) before matching; add phone patterns for national formats (PK, UK, IN, intl `+` generic 8–15 digits with separators), currency-before/after and ranges for salary. |
| B1-B04 | Wipe also removes `*.tmp` atomic-write leftovers, the Chromium session/profile data, and the keychain item (via the KeyWrapper abstraction; on macOS through `safeStorage`-adjacent cleanup — if Electron offers no API, delete the wrapped keys so the item is useless and document). |
| B1-B05 | Logger uses the same normalization + pattern set as B1-B03 (share one module), plus non-ASCII emails, escaped-JSON credentials, `*_APP_ID=`/`*_KEY=` env shapes, Bearer tokens of any length ≥ 8, and redacts object *keys* that match secret shapes. |
| B1-B06 | Tracker: before ExcelJS load, inspect the zip central directory — cap total uncompressed size (e.g. 100 MB), entry count, and compression ratio (e.g. > 100× → `too_large`). |
| B1-B07 | Tracker refuses symlinked `Tracker.xlsx` (lstat) and never follows links when backing up. |
| B1-B08 | TeX log sanitizer unwraps 79-column line wrapping before redacting home paths. |
| B1-B09 | `withAllowedHosts` validates each entry as a bare hostname (punycode, no `@ / # ? :` or spaces) and rejects anything else. |
| RetestB note 1 | HttpClient: on cross-host 307/308 redirect, refuse (do not re-send the body); same-host 307/308 OK. |
| TesterB note 3 | Packaged builds also refuse `--no-sandbox`, `--disable-web-security`, `--js-flags`, `--proxy-server`, `--host-rules`, `--host-resolver-rules`. |
| TesterB note 4 | `data.wipe` requires a native confirmation dialog in main listing what will be deleted (modal to the sender window; injectable for tests). |
| TesterB note 5 | TeX: disk-usage cap on the temp dir while compiling (kill on > 50 MB); sweep orphaned `rozgar-tex-*` temp dirs at startup. |
| B1-01 | Add `ai.claudeModelByTask` (partial record LlmTask → model id from an allowlist) to the settings contract; gateway uses it. **Contract change approved.** |

Carried to M2/M3 (recorded, not fixed now): JobRecord needs a company join; content store must use `ON CONFLICT DO UPDATE` (not REPLACE); ingested text must be fenced as untrusted in tailoring prompts; tracker bulk re-sync should batch; B1-02 pdf.js worker (M3); B1-03 canvas exclusion (M4).

## Fix assignment (round 1)
- **Fixer 1 — data-in:** B1-A01–A08, B1-B01, B1-B06, B1-B07. Owns `src/main/ingest/**`, `src/main/pipeline/**`, `src/main/sources/**`, `src/main/tracker/**` + their tests.
- **Fixer 2 — core/security:** B1-B02–B05, B1-B08, B1-B09, B1-01, notes (307/308, switches, wipe confirm, TeX caps/sweep). Owns `src/main/{llm,log,net,secrets,settings,db,paths.ts,index.ts}`, `src/main/resume/compiler.ts`, `src/shared/contracts/settings.ts` + their tests.

## Fix status (round 1, fixer 2 — core/security)
| Item | Status |
|---|---|
| B1-B02 | fixed (1fc505a): repair note carries schema paths (unknown/record keys → `*`) and app-written messages only; zod messages are never sent |
| B1-B03 | fixed (1fc505a): shared `src/main/log/pii.ts` (normalization + patterns) |
| B1-B05 | fixed (1fc505a): logger uses `src/main/log/pii.ts`; object keys are redacted too |
| B1-B09 | fixed (2192321) |
| RetestB note 1 (cross-host 307/308) | fixed (2192321): POST refused with `BLOCKED_URL`; GET still follows |
| B1-B08 | fixed (85574b8) |
| TesterB note 5 (TeX disk cap + orphan sweep) | fixed (85574b8; startup wiring in fcec083) |
| B1-B04 | fixed (fcec083) |
| TesterB note 3 (packaged switches) | fixed (fcec083) |
| TesterB note 4 (wipe confirmation) | fixed (fcec083) |
| B1-01 | fixed (d25e25d) |

---
# Round 2 triage — data-in (orchestrator)
Retest A: 10/11 Fixer-1 fixes verified; **B1-B06 reopened and raised to High** (7 KB merged-cell file → uncatchable OOM of main). New: B1-RA01 (Medium), RA02–RA06 (Low). All approved.

| Bug | Decision |
|---|---|
| B1-B06 (High) | **Two layers.** (1) Guard: read *every* central-directory record (ignore the EOCD count; reject mismatch), anchored exact-path matching for worksheets/sharedStrings the way ExcelJS resolves them (reject any entry whose normalized name ExcelJS would treat as a sheet but isn't `xl/worksheets/sheet<N>.xml`), cap `mergeCell` count and total merged area, cap max column/row index (e.g. col ≤ 50, row ≤ 50,000 for a tracker), cap sharedStrings count. (2) **Isolation:** all ExcelJS load/save runs in a `worker_threads` Worker with `resourceLimits` (e.g. maxOldGenerationSizeMb 256) and a timeout; worker OOM/timeout → `too_large`/`corrupt` result, main never crashes. Test: every bypass from retest A returns a typed failure and main stays alive. |
| B1-RA01 | Linear-time rewrite of the remaining `markdown.ts` line regexes; whitespace normalizer covers all `\p{White_Space}`. Perf test at cap. |
| B1-RA02 / RA05 | robots: no silent rule truncation — keep all rules up to the 512 KiB file cap with a linear matcher (compile once; per-link cost O(path × rules) is fine at that size); if the work budget is exhausted, stop the crawl with a clear "robots.txt too complex" warning instead of mislabelling pages as disallowed. |
| B1-RA03 | Canada + remote-in-another-region without "remote" attached to Canada → `unknown` again (restore pre-fix behaviour for those shapes; keep the B1-A04 cases). |
| B1-RA04 | Strip `\p{Default_Ignorable_Code_Point}` plus unassigned code points. |
| B1-RA06 | Refuse a `Tracker.xlsx` with `nlink > 1` (POSIX) with a clear message; never back up hard-linked files. |

## Fix assignment (round 2a)
- **Fixer 3 — data-in:** B1-B06, B1-RA01–RA06. Owns `src/main/{ingest,pipeline,sources,tracker}` + their tests (incl. `tests/security/m1-retestA/`, `tests/security/m1-fixer1/`). Core/security round 2 waits for Retest B.

## Fix status (round 2a, fixer 3 — data-in)
| Item | Status |
|---|---|
| B1-B06 (High) | **reopened** (retest A2: entry-name differential, B1-RA2-01 in `bugs-retestA2.md`) — was fixed (71aeacf guard, a42e76d worker). Guard: JSZip-exact central-directory walk (EOCD counts/size must match the records), ExcelJS part names (one leading `/` stripped, unanchored patterns → only canonical names accepted), Unicode-path extra field refused, column ≤ 50 / row ≤ 50,000 for cells and merges, ≤ 1,000 merges with merged area counted as cells, data-validation and defined-name areas ≤ maxCells, `<col>` ≤ 16,384, sharedStrings ≤ maxCells, DOCTYPE refused, quote/comment/CDATA-aware streaming scanner. Worker: all ExcelJS load/save in `out/main/tracker-worker.js` (worker_threads), 768 MB per-request memory budget enforced by a main-thread RSS watchdog, V8 `resourceLimits` at 2x, 30 s timeout → `too_large`. Tests: `tests/security/m1-fixer3/tracker-bombs.test.ts`, `tracker-guard.test.ts`, `tests/e2e/tracker-worker.spec.ts`. |
| B1-RA01 | **reopened** (retest A2: `inline()` link/bracket regexes still O(line × 500); 1 MiB `.md` ≈ 1.65 s) — was fixed (c3a857d) |
| B1-RA02 / RA05 | fixed (c3a857d): no rule cap; budget charged per actual work (100 M); `RobotsRules.exhausted()` → the crawl stops with a "robots.txt too complex" warning |
| B1-RA03 | fixed (c3a857d): remote_ca from a foreign remote group only when "Remote" opens the first group, unqualified by `(...)` |
| B1-RA04 | fixed (c3a857d) |
| B1-RA06 | fixed (a42e76d): `nlink > 1` refused (lstat and on the open handle) with a hard-link message; never backed up |

Finding for the orchestrator: Node's `resourceLimits` alone does **not** protect main. A worker that hits its heap limit can still abort the whole process ("FATAL ERROR: Reached heap limit", reproduced on Node 23.11 with 128-512 MB limits, non-deterministically). Hence the main-thread RSS watchdog that terminates the worker well below the V8 limit. A separate process (Electron `utilityProcess`) would be the stronger boundary if this ever proves insufficient.

---
# Round 2 triage — core/security (orchestrator)
Retest B: all Fixer-2 items verified, none reopened. New: B1-RB01 (Medium), RB02–RB06 (Low). All approved.

| Bug | Decision |
|---|---|
| B1-RB01 | Rewrite `pii.ts` number/salary matching as a linear tokenizer (scan digit groups once, then classify the token sequence); no backtracking regex over digit groups. Perf test: every pathological shape at 200K chars < 200 ms per redactor. |
| B1-RB03 (design) | **Cloud redaction stops using generic salary patterns.** It masks the user's own sensitive values exactly (Profile salary range in all common spellings — `95000`, `95,000`, `95 000`, `95k`, `$95K` …, plus phone last-7, email, address parts, self-ID/work-auth values) plus generic **email** and **phone** patterns. Generic phone matching requires a `+` prefix or separators; a bare digit run is masked only if it matches the profile phone. Resume metrics (`$2M`, `120k+ users`, ranges of requests) and job IDs must pass through. **Logs keep the generic salary patterns** (over-masking in logs is harmless) via the new linear tokenizer. |
| B1-RB02 | Add the leaking shapes to the patterns the decision above keeps: profile-salary spellings with cents/Quebec format/k-ranges/currency codes (PKR, Rs, ₹, CAD, $CA); phone separators `/` and `·`; `00`-prefixed international; French national format. |
| B1-RB04 | Wipe sets a global "wiping" gate *before* the first async step: every IPC handler except the wipe itself returns `FAILED` ("Rozgar is resetting") while it's set. |
| B1-RB05 | Final disk-usage check after TeX exits (and before reading the PDF); over cap → `output_too_large`. |
| B1-RB06 | Packaged builds switch from a denylist to an **allowlist** of command-line switches (only what macOS/Windows launchers pass, e.g. `-psn_*`, `--allow-file-access-from-files` must NOT be on it; document the list). Unknown switch → exit 1 with a log line. |
| RetestB notes | Orphan sweep: at startup remove all `rozgar-tex-*` dirs owned by the user before the first compile (no age gate needed since none are in use yet). Wipe failing after confirmation still restarts the app. |

Not doing now: numbers split across `untrusted[]` items (profile values are matched per string; acceptable), `extraPatterns.accept` hook (no current caller).

## Fix assignment (round 2b)
- **Fixer 4 — core/security:** B1-RB01–RB06 + notes. Owns `src/main/{llm,log,net,secrets,settings,db,paths.ts,index.ts}`, `src/main/resume/compiler.ts` + tests (incl. `tests/security/m1-retestB/`, `tests/security/log/`, `tests/security/llm/`). Runs alongside Fixer 3 (data-in, disjoint files).

## B1-04 — Tracker worker isolation is a watchdog, not a hard process boundary
- Severity: Medium · Module: src/main/tracker (worker host) · Found by: Fixer 3 · Status: **deferred to M3** (orchestrator decision)
- `worker_threads` heap-limit can still abort the whole process; Fixer 3 added an RSS watchdog (768 MB budget, 20 ms sampling) + V8 limits + 30 s timeout. All known bombs are already refused by the guard before ExcelJS runs.
- **Decision:** when M3 wires the tracker into the real main process, move the ExcelJS host to Electron `utilityProcess` (works with the fuses; crash isolated to a separate OS process), keeping the same host interface. Also verify `tracker-worker.js` loads from the packaged asar (may need `asarUnpack`).

## Fix status (round 2, fixer 4 — core/security)
| Item | Status |
|---|---|
| B1-RB01 | fixed (85c63b2): `scanNumbers` single-pass digit-group scanner + constant look-around classification in `src/main/log/pii.ts`; every ledger shape (and ~60 more) at 200K chars < 200 ms per redactor (cloud, cloud+Profile, log) |
| B1-RB02 | fixed (85c63b2): Profile salary in cents/Quebec/lakh/k-range/PKR-Rs-₹-INR-CAD-$CA spellings (cloud) and generically (logs); `/` and `·` phone separators, `00` international, French national format (both) |
| B1-RB03 | fixed (85c63b2): cloud = Profile values (`sensitiveValues`, phone digits incl. bare runs, new `RedactionRules.salary`) + generic email/phone (prefix or separators); generic salary/address/postal are log-only |
| B1-RB04 | fixed (6c407c5): `createWipeGate` + `gateHandlers` (every channel but `data.wipe` → FAILED "Rozgar is resetting.") engaged before the first await; secrets store also refuses writes after `clearAll` |
| B1-RB05 | fixed (6c407c5): final `dirSize` check after TeX exits → `output_too_large` |
| B1-RB06 | fixed (d90c74c): packaged switch allowlist (`src/main/launch-switches.ts`; list and research in NOTES-security-core.md), denylist kept as second layer |
| RetestB note 2 (orphan sweep age gate) | fixed (6c407c5): `startStartupTexSweep` (no age gate) at startup, awaited by `compileTex`; live compile dirs never swept |
| RetestB note 3 (wipe throws after confirmation) | fixed (6c407c5): restart in `finally` once confirmed |

## B1-05 — Flaky timeout in the zip-guard "many small entries" test
- Severity: Low · Module: tests/security/m1-retestA/fixer1-files.test.ts (+ tracker zip guard) · Found by: orchestrator · Status: fixed (f618364, aeea7f1)
- Times out at Vitest's 5 s default under machine load (seen by orchestrator and Fixer 4); passes alone. Fix: make the guard/test fast enough to stay well under 1 s (smaller fixture that still exercises the total cap, or a guard speed-up), or set an explicit timeout with justification. A flaky suite is not acceptable for the milestone exit.

---
# Round 3 triage — core/security (orchestrator)
Retest B2: all Fixer-4 items verified, none reopened. New: B1-RB2-01…07, all Low. Approved (all small; fixing now to exit M1 clean):

| Bug | Decision |
|---|---|
| B1-RB2-01 | Generic phone matching must not fire on: currency-prefixed numbers/ranges (`$65000-70000`), date-like `MM/YYYY`/`MM/YY` ranges, slash-separated counts of mixed lengths, and `+<digits> <word>` counts (`+15 000 000 users`). A range touching the user's salary masks only the profile-matching end. |
| B1-RB2-02 | Profile salary also matched as: number words (`ninety-five thousand`, `95 - 110 thousand`), bare hourly ranges when the profile is hourly (`45 to 55`), glued ranges (`95K110K`). No partial leftovers that trip `leftovers()`. |
| B1-RB2-03 | `leftovers()` must ignore text inside redaction tags (scan the redacted text with tags removed/replaced by a non-alphanumeric sentinel). Test with Profile names `Reda`, `Sonal`, `Act`, `Ed`. |
| B1-RB2-04 | Profile values matched after the same normalization as the input (case-fold, collapse/remove spaces and hyphens for postal codes and phone digits; strip phone extensions before digit matching). Add `buildRedactionRules(profile)` helper in `src/main/llm/` so M2 passes the right fields (no city, no raw enum words). |
| B1-RB2-05 | `build/after-pack.cjs` re-signs with `--options runtime` (hardened runtime, ad hoc) so `DYLD_*` injection is blocked; verify `DYLD_INSERT_LIBRARIES` is ignored on the packaged build. Packaged main also ignores/clears `ELECTRON_ENABLE_LOGGING`, `ELECTRON_LOG_FILE`, `NODE_V8_COVERAGE` (and similar `ELECTRON_*`/`NODE_*` debugging vars) at startup. |
| B1-RB2-06 | Restart-after-confirm also covers `close()` throwing (wrap the whole post-confirm sequence). |
| B1-RB2-07 | TeX temp dirs are namespaced per instance (include a hash of the userData path) and the sweep only touches its own namespace; plus skip dirs holding a live lock file (pid of a running process). |
| B1-05 + RB01 timing flake | All wall-clock perf assertions use a shared helper that measures CPU-bound work with a generous budget under load (median of 3 runs, budget scaled by a calibration loop), so suites are deterministic. Heavy fixtures shrunk where possible. |

## Fix assignment (round 3)
- **Fixer 5 — core/security + test reliability:** B1-RB2-01…07, B1-05, the RB01 timing flake. Owns `src/main/{log,llm,db,index.ts,launch-switches.ts,resume/compiler.ts}`, `build/after-pack.cjs`, a new `tests/helpers/perf.ts`, and perf assertions in any test file (only the timing mechanism — not test logic). Data-in round 3 (if Retest A2 finds anything) runs after.

---
# Round 3 triage — data-in (orchestrator)
Retest A2: B1-B06 and B1-RA01 **reopened**; new B1-RA2-01 (High), RA2-02…04 (Medium), RA2-05…07 (Low). The worker contained every bomb (main stayed up), but guard/parser disagreement is a design flaw. All approved:

| Bug | Decision |
|---|---|
| B1-B06 / B1-RA2-01 (High) | **Normalize-then-parse.** The guard no longer just inspects the user's file: it *re-packs* a canonical workbook in memory and only that is handed to ExcelJS. Rules: central-directory name must equal the local-header name; reject names with `.`/`..`/empty segments, backslashes, leading `/`, Unicode-path extra fields, duplicates; copy only whitelisted part names (workbook, sheets, sharedStrings, styles, rels, content types, theme, docProps — drop everything else with a warning); every copied part passes the caps. ExcelJS never sees bytes the guard didn't check. Worker + watchdog stay as the second layer. |
| B1-RA2-02 | Caps on `styles.xml` (cellXfs/fonts/fills/borders/numFmts counts, e.g. ≤ 5,000 each) and rich text (runs per string ≤ 256, any shared string ≤ 32,767 chars like Excel's own limit); cell references to shared strings counted against total text budget. |
| B1-RA2-03 | Whole-column / full-height data validations are **accepted**: during re-pack, clip validation ranges to the sheet's used rows + 1,000 instead of refusing. Same for defined names where safe; otherwise drop with a warning. |
| B1-RA2-04 | `x14:dataValidation` (extLst) is accepted and passed through (not corrupt). If ExcelJS drops it on save, re-add our own Status list validation and emit a warning. |
| B1-RA01 (reopened) | `inline()` link/bracket handling rewritten as a linear scanner. Perf test: 1 MiB `.md` and 200 k README of `[`/`](`/`![` shapes < 200 ms (use `tests/helpers/perf.ts` from Fixer 5 once merged; until then the existing pattern). |
| B1-RA2-05 | robots budget must never trip on ordinary files: ordinary 512 KiB robots.txt with a 50-page crawl completes; hostile files still stop within 1 s. Budget scales with actual matcher work, not a fixed count. |
| B1-RA2-06 | City is only set if the token sequence before the province matches the known-city gazetteer (fuzzy on accents/case); otherwise `city: null`, province kept. |
| B1-RA2-07 | Keep ZWJ/ZWNJ (U+200C/U+200D) when both neighbours are letters/marks of the same script or part of an emoji sequence; strip otherwise. Test Persian, Sinhala, Malayalam, Devanagari, emoji. |

B1-04 (utilityProcess) stays M3, but its rationale is updated: after re-pack, guard and parser see identical bytes.

## Fix assignment (round 3, data-in)
- **Fixer 6 — data-in:** B1-B06, B1-RA2-01…07, B1-RA01. Owns `src/main/{ingest,pipeline,sources,tracker}/**`, `electron.vite.config.ts` (tracker worker only), related tests (`tests/security/m1-retestA2/`, `m1-fixer3/`, `m1-retestA/`, `tests/unit/{tracker,ingest,sources}/`). Fixer 5 may edit only timing lines in tests at the same time — keep test logic edits minimal to ease merging.

## Round 3 fixes — core/security (Fixer 5)
| Bug | Status |
|---|---|
| B1-RB2-01 | fixed (f6d859a) |
| B1-RB2-02 | fixed (f6d859a) |
| B1-RB2-03 | fixed (f6d859a) |
| B1-RB2-04 | fixed (f6d859a) — `buildRedactionRules(profile)` in `src/main/llm/redaction-rules.ts` |
| B1-RB2-05 | fixed (b87b40b) — hardened-runtime ad-hoc signature; packaged build refuses debugging env vars (exit 1) |
| B1-RB2-06 | fixed (e2da5f4) |
| B1-RB2-07 | fixed (ca74790) |
| B1-05 | fixed (f618364, aeea7f1) — smaller zip-guard fixture + explicit timeouts on heavy-fixture tests |
| RB01 timing flake | fixed (f618364, 3cb3e8f, 896942c) — every wall-clock perf assertion uses `tests/helpers/perf.ts`; fake key wrapper made authenticated (AES-GCM) to remove a 1-in-256 flake |

## B1-06 — Intermittent LaTeX compile failure in the unit suite ("no output PDF file produced")
- Severity: Medium (until root-caused) · Module: src/main/resume/compiler.ts (+ startup TeX sweep / namespacing from B1-RB2-07) · Found by: orchestrator · Status: fixed (0e1b06c)
- Seen once in a full `npm run check` right after merging Fixer 5; two re-runs green. Suspects: the new startup sweep or namespaced temp dirs interacting across parallel Vitest workers (same pid, different instances), or CPU starvation hitting the 30 s timeout/disk cap. Must be root-caused, not retried away.
- Root cause (Fixer 7): compile dirs live in the user's shared OS temp dir and were deleted under a running pdflatex. (1) The observed failure: Fixer 6 ran `npm run test:e2e` (17:20–17:22, two runs, many Electron launches) from a tree without Fixer 5's change while the post-merge `check` ran; that build's startup sweep removes every `rozgar-tex-*` dir with no age gate or lock check. Deleting the cwd mid-run gives exactly `!  ==> Fatal error occurred, no output PDF file produced!` (exit 1, so `compile failed: failed`). Reproduced on demand: the old sweep looping in a private `TMPDIR` broke 6 TeX tests in 1/1 runs. (2) A gap in the current code: the dir existed without its owner lock between `mkdtemp` and the lock write, so a sweep from another module copy (Vitest worker thread, same pid) or a same-namespace instance removed it (`ENOENT … chmod/.rozgar-owner`; 3 of 5 stress runs failed). Not starvation (that would be `timeout`), not the disk poll (`output_too_large`).
- Fix: dirs are created and locked under `rozgar-texnew-*` (no sweep matches it) and then renamed to `rozgar-texjob-<ns>-<hex>`, a prefix no older sweep matches. The sweep goes by the lock, not the age: it skips a live owner (any thread or process). A lockless or dead-owner `texjob` dir is removed. Staging dirs and pre-namespacing dirs keep the 60 s age gate. Regression: `tests/security/resume/b1-06-sweep-races.test.ts` (a sweep before every fs step of a compile, from another module copy, from a same-key copy and from an old build; an old-build sweep while a fake engine and real pdflatex run; leftovers still removed). 5 of its tests failed before the fix. After the fix: 0 of 6 stress runs failed.

## B1-07 — Intermittent pass of the "3 M shared strings → too_large" tracker-bomb test
- Severity: Low · Module: tests/security/m1-fixer3/tracker-bombs.test.ts · Found by: Fixer 5 · Status: fixed (e715453): the layer-2 service run of this bomb uses a 96 MB worker (192 MB V8 heap), which 3 M strings can never fit; layer 1 refuses it deterministically (500 k string cap); the watchdog also counts memory main frees during the request (f9401c5)
- 2/16 full runs the 160 MB worker survived and returned ok. Memory/GC edge; make the fixture/limit deterministic.

## Fix status (round 3, fixer 6 — data-in)
| Item | Status |
|---|---|
| B1-B06 / B1-RA2-01 (High) | fixed (9178ff2; b2ec3b1 streams parts through DEFLATE; f9401c5 watchdog): `repackTracker` builds a canonical zip from whitelisted, scanned parts with its own names, rels and content types; ExcelJS loads only that. Local ≠ central names, `.` / `..` / empty segments, backslashes, a leading `/`, control characters, duplicates (also case-insensitive) and Unicode-path fields are refused by the guard. Tests: `tests/security/m1-fixer6/tracker-repack.test.ts`, `m1-retestA2/tracker-a2.test.ts` (flipped) |
| B1-RA2-02 | fixed (9178ff2): styles ≤ 10,000 records per kind; ≤ 256 runs and ≤ 32,767 chars per string; shared-string references charged their runs (≤ 1 M) and characters (≤ 100 M) |
| B1-RA2-03 | fixed (9178ff2): validation rows clipped to used rows + 1,000 (columns kept; ≤ 1 M cells after clipping); an over-budget single-range defined name clipped the same way, a multi-range one dropped (reported) |
| B1-RA2-04 | fixed (9178ff2): `x14:dataValidation` passed through; a save loses it (ExcelJS), so Rozgar re-adds its Status list and warns (`content_dropped`) |
| B1-RA01 | fixed (1c7dafe): linear `inline()` scanners, differential-tested against the former regexes on 30,000 random lines (`tests/security/m1-fixer6/markdown-inline.test.ts`) |
| B1-RA2-05 | fixed (c875bc7): budget charged per rule checked + characters actually compared (500 M units, about 0.5 s); ordinary 512 KiB files (0–25 % wildcards) serve 1,000 links |
| B1-RA2-06 | fixed (c875bc7): city only from the gazetteer, else null with the province kept |
| B1-RA2-07 | fixed (c875bc7): one ZWNJ/ZWJ kept between letters/marks of one joining script (Arabic, Indic, Sinhala, ...), a ZWJ after a virama and inside emoji ZWJ sequences; stripped elsewhere (also in Latin/Cyrillic text) |

## B1-08 — `wipe.spec` e2e flake on leftover Chromium `DIPS` files
- Severity: Low · Module: tests/e2e/wipe.spec.ts / src/main/db/wipe.ts · Found by: Fixer 6 · Status: fixed (8f9b801; DIPS holds no Rozgar data, test allow-list + empty-sites check)
- One pre-merge run failed because Chromium re-created `DIPS` files after the wipe. Either the allow-list of benign re-created files in the test must include DIPS (if it contains no Rozgar data), or the wipe must clear it after session shutdown. Decide with evidence.
