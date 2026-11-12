# M1 — Tester A findings (functional + spec conformance, ingestion security)

Scope: all six M1 cards. Security work is limited to M1-6 ingestion (tester B owns M1-1…M1-5 security).
Every open bug has an `it.fails` test that names its id. When the bug is fixed the test starts passing and
vitest reports it, so the fixer flips it to `it`.

New tests:
- `tests/integration/m1/sources-pipeline-db.test.ts`: recorded and synthetic fixtures → all 5 adapters → normalize → dedupe → filter → real encrypted `job`/`company` tables → `JobRecordSchema`; DiscoveryError mapping; extra location cases.
- `tests/integration/m1/ingest-resume-pool.test.ts`: tex + GitHub + text-file items in one real `content_item` table; idempotency at DB level; render + pdflatex compile of a mixed pool (2-page overflow, escaping).
- `tests/integration/m1/tracker-llm-seams.test.ts`: Application → `trackerRowIdFor` → Tracker.xlsx → user edits (ExcelJS) → statuses; tracker failure → DiscoveryError; gateway + MockProvider → real `llm_usage` → `ai.usage` report (repair retry, localOnly, double invalid output).
- `tests/integration/m1/performance.test.ts`: 5,000 postings, a 2,000-row tracker, merging 1,000 candidates into a 2,000-item pool.
- `tests/security/m1-testerA/ingest-hostile.test.ts`: ReDoS, invisible characters, robots, redirects, links, rate limits, token handling, `readTextFileCapped` special files.
- `tests/e2e/m1-testerA-settings.spec.ts`: settings/secrets over the real bridge (patch semantics, rejections, write-only secrets, clear, persistence).
- `vitest.config.ts`: `tests/integration/**` added to `include` so `npm run check` runs the integration tests.

## B1-A01 — Portfolio SPA-shell regex is quadratic: a hostile start page freezes main for minutes
- Severity: High
- Module: src/main/ingest/portfolio.ts:55 (used at :250)
- Found by: tester A · Status: fixed (f8c6ad4)
- Repro: `tests/security/m1-testerA/ingest-hostile.test.ts` › "B1-A01 …". Start page `<div ` + `id=root `×30,000 (240 KB, no `>`). `SPA_SHELL = /<div\b[^<>]*\bid\s*=…["']?[^<>]*>\s*<\/div>/i` backtracks: each `id=root` is a split point for the first `[^<>]*`, and for every split the second `[^<>]*` rescans to the end. Measured: 480 KB → 17.5 s. The importer accepts up to 3 MiB (`maxBytes`), which is about 10 minutes. The regex runs synchronously on the main thread, so the AbortSignal can't stop it and IPC/UI hang.
- Expected / Actual: linear time, as the ingestion module's header promises / main-process DoS from one page on the user's portfolio host (or a host it redirects to on the same origin). Fix: test only a bounded prefix (e.g. the first 64 KB), or use a linear scan: find `id=` inside `<div` tags with `indexOf` and a bounded attribute regex.

## B1-A02 — Text-file ATX heading regex is O(n²) per line (~6 s for a 1 MiB file)
- Severity: Medium
- Module: src/main/ingest/textfile.ts:133
- Found by: tester A · Status: fixed (f8c6ad4)
- Repro: `tests/security/m1-testerA/ingest-hostile.test.ts` › "B1-A02 …". Lines of `# a` + 4,990 spaces + `x`. The lazy `(.*?)` followed by `(\s+#+)?\s*$` retries the whole space run for each character. 80 lines take more than 1 s; a full 1 MiB file (200 such lines, inside the cap) takes 6.2 s for `.txt` and for `.md`. The file comes from the native dialog (user-chosen), so a crafted shared file is the threat.
- Expected / Actual: linear parse / main thread blocked for seconds. Fix: match the heading marker with `^\s{0,3}#{1,6}\s+`, take the rest, and strip a trailing `#` run with `trimEnd` plus a simple loop (or `/\s#+$/` on the already trimmed string).

## B1-A03 — Cross-source dedupe misses aggregator copies whose company name has a legal suffix
- Severity: Medium
- Module: src/main/pipeline/dedupe.ts:59 (`dedupeHash` → `companyNameKey`)
- Found by: tester A · Status: fixed (3cc52cd)
- Repro: `tests/integration/m1/sources-pipeline-db.test.ts` › "B1-A03 …". The board posting has `companyName: 'Geotab'`; the Adzuna copy has `'Geotab Inc.'`, with the same title and city. `companyNameKey` keeps `inc`, so the hashes differ. Aggregator URLs are adzuna/jooble redirectors (see the fixtures), so the canonical-URL key can't match either. Aggregators usually report the legal name ("Shopify Inc.", "Hootsuite Media Inc.", "… Ltd.", "… Corp.", "… ULC").
- Expected / Actual: one job (the board copy is kept) / both appear in the review queue. The existing unit test passes only because both of its names contain "Inc". Fix: strip legal-form suffixes (inc, ltd, llc, corp, corporation, co, ulc, lp, limited, incorporated, ltée, inc., s.e.n.c.) in the dedupe company key only. The registry `nameKey` contract can stay as it is.

## B1-A04 — "Remote US/Canada" is Canadian but loses its remote type
- Severity: Low
- Module: src/main/pipeline/location.ts:260 (`relevant` groups)
- Found by: tester A · Status: fixed (3cc52cd)
- Repro: `tests/integration/m1/sources-pipeline-db.test.ts` › "B1-A04 …". `/` splits the string into "Remote US" (verdict `no`) and "Canada" (`yes`). Only `yes` groups are considered for workplace type, so `remote` stays `unknown`. "Remote - USA & Canada" and "US or Canada (Remote)" correctly give `remote_ca`.
- Expected / Actual: `{canada:'yes', remote:'remote_ca'}` / `{canada:'yes', remote:'unknown'}`. The job then fails a `remote: ['remote_ca']` filter and gets province/city filtering, although it is country-wide.

## B1-A05 — Description-only supplementary items render as empty project entries (no warning)
- Severity: Medium
- Module: src/main/resume/renderer.ts:86-132 (block layout); seam with src/main/ingest/github.ts / textfile.ts / portfolio.ts
- Found by: tester A · Status: fixed (06bed22)
- Repro: `tests/integration/m1/ingest-resume-pool.test.ts` › "B1-A05 …". Import the fixture master.tex and GitHub `octocat`, then `render(template, pool, selectAll(...))`. Every GitHub, portfolio and text-file heading item keeps its content in `item.text` (description, topics, README excerpt) and has no child bullets. The fixture's project layout has no `orgline` slot, so `renderOrgLine` output (the only place `item.text` is used) is discarded. The entry renders as just `\href{…}{rozgar}` + date with an empty `multicolumn`, and there are no warnings.
- Expected / Actual: the item's description is rendered (e.g. as a bullet), or the renderer warns `item X has text but no place in this layout` / content silently dropped. M2 tailoring can work around it by emitting bullets with `sourceItemId` = the item id, but `selectAll` and any selection without bullets yield an empty entry. Decide the contract: either ingestors emit child bullets, or the renderer maps `text` to a bullet when the layout has no orgline.

## B1-A06 — `readTextFileCapped` hangs forever on a FIFO named `*.txt`
- Severity: Low
- Module: src/main/ingest/service.ts:123
- Found by: tester A · Status: fixed (e66391e)
- Repro: `tests/security/m1-testerA/ingest-hostile.test.ts` › "B1-A06 …" (POSIX). Run `mkfifo pipe.txt`, then `readTextFileCapped('pipe.txt')`. `open(path, 'r')` blocks until a writer appears, and the `isFile()` check only runs after it. The IPC call never settles and one libuv threadpool thread stays blocked (with four of them, all fs work in main stalls).
- Expected / Actual: prompt `unsupported` / never settles. Fix: `lstat`/`stat` the path first and refuse non-regular files, then open with `O_RDONLY | O_NONBLOCK` (constants exist on POSIX) and keep the post-open `fstat` check against TOCTOU. Symlinks to `/dev/zero`/`/dev/urandom` and directories named `.txt` are already rejected (tested).

## B1-A07 — Unicode tag characters, variation selectors and private-use glyphs survive ingestion cleaning
- Severity: Low
- Module: src/main/ingest/sanitize.ts:24 (`INVISIBLE`)
- Found by: tester A · Status: fixed (e66391e)
- Repro: `tests/security/m1-testerA/ingest-hostile.test.ts` › "B1-A07 …". `cleanText('a\u{E0041}\u{E0042}b️c')` keeps all of them. Tag characters (U+E0000–E007F) are the invisible "ASCII smuggling" channel used to hide prompt-injection text from the user while LLMs still read it. Ingested text goes into the content pool, so into M2 prompts. Private-use glyphs (U+E000–F8FF) end up in the resume and fail the ATS `no_icon_glyphs` check.
- Expected / Actual: stripped (SECURITY: untrusted text "stripped of control chars") / kept. Fix: add `\u{E0000}-\u{E007F}`, `︀-️`, `\u{E0100}-\u{E01EF}`, `-` (plus planes 15–16 PUA) to the class, using the `u` flag.

## B1-A08 — robots.txt matching cost is unbounded (rules × every unique link), ~7 s stall
- Severity: Medium
- Module: src/main/ingest/portfolio.ts:297-301, src/main/ingest/robots.ts:24
- Found by: tester A · Status: fixed (f8c6ad4)
- Repro: `tests/security/m1-testerA/ingest-hostile.test.ts` › "B1-A08 …". The test uses a ~130 KB robots.txt (5,000 `Disallow: /*a*a*a*a*a*b` rules; the cap is 512 KiB) and one page with 200 same-origin links of about 1,500 characters. `isAllowed` runs for every unique link before the `seen.size <= maxPages*20` queue cap applies, and each call tests every rule with an O(path × pattern) glob. Measured: 7.3 s, synchronous on main.
- Expected / Actual: bounded work / multi-second freeze, growing with the robots size and the link count. Fix: apply the queue cap before the robots check, cap the rule count (e.g. 1,000) and the path length checked (e.g. 2,000), and dedupe identical patterns.

## Notes (not bugs, or for M2/M3)
1. **`job` table → `JobRecord` needs a join.** The `job` table has no `company_name`, but `JobRecordSchema` requires `companyName`. M2's repo must join `company` (the integration test does this). Otherwise all other `Job` fields round-trip exactly through the table.
2. **M3 `ContentStore.upsert` must use `ON CONFLICT DO UPDATE`, never `INSERT OR REPLACE`.** `content_item.parent_id` is `ON DELETE CASCADE` with `foreign_keys=ON`, so REPLACE on a parent deletes its children (demonstrated in `ingest-resume-pool.test.ts`). With DO UPDATE, re-imports are idempotent at DB level and edits keep bullets (verified).
3. **Untrusted ingested text in the "trusted" prompt part.** The LLM gateway notes put the content pool in `trusted` (cached, unfenced). GitHub READMEs and portfolio pages are third-party text. M2 should fence supplementary-source items (`source.kind` ≠ tex/manual) as untrusted, or include only the user-locked ones.
4. **Classifier nits:** "Account Executive, Mid-Market" → level `mid`; "Executive Assistant to the CEO" → `senior`; "Marketing Coordinator" → `admin`; "Remote, CA" and Workday "CA-Remote" are dropped as California (`CA-ON-Toronto` works). "Ottawa-Gatineau" → `unknown`. 150 other real-world strings (Workday codes, postal codes, bilingual, Québec, ambiguous London/Paris/Windsor/Kingston/Victoria/Richmond/Waterloo) were parsed correctly.
5. **Text-file section words swallow titles:** a heading that is only "Project", "Portfolio", "Tools" or "Profile" switches the section instead of naming an item, so a project literally called "Portfolio" loses its title.
6. **Ingest lock is per kind:** a GitHub import and a text-file import can merge concurrently from the same stale `list()` snapshot, so cross-source near-duplicates can slip in. "This import is already running" uses code `invalid_input` (a `busy` code would read better in the UI).
7. **Performance (this Mac):** 5,000 postings normalize in 1.7 s, dedupe in 35 ms, filter in 1 ms. Merging 1,000 candidates into a 2,000-item pool takes 1.4 s (O(incoming × pool) similarity scans; fine for real pools). Each tracker append rewrites the workbook: about 120 ms at 2,000 rows, and 2,000 sequential appends took about 94 s. That is fine for 15–25 a day, but a bulk "re-sync all" in M3 should batch. Reading 2,000 rows takes 36 ms.
8. **Job Bank / packaged / misc verified:** the packaged `--mac dir` build starts, the fuses are set as specified (`npx @electron/fuses read`), and `packaged.spec.ts` gives 7 passed, 1 skipped (documented). GitHub 403 rate limit with `x-ratelimit-remaining: 0` → `rate_limited`. Header-injecting tokens and usernames are rejected before any request. Tokens never appear in URLs or errors. Robots `Disallow: /` for rozgar and 5xx robots both stop the import. Cross-host, `http:`, `javascript:` and protocol-relative links are never fetched. The portfolio host is scoped per call and not left on the shared client.
