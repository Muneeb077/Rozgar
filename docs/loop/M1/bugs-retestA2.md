# M1 — Retest A2 findings (Fixer 3 round 2: ingest, pipeline, sources, tracker)

Scope: B1-B06 (71aeacf guard, a42e76d worker), B1-RA01…RA06 (c3a857d, a42e76d).
Tests: `tests/security/m1-retestA2/tracker-a2.test.ts`, `tests/security/m1-retestA2/parsers-a2.test.ts`
(helpers: `raw-zip.ts`, a raw ZIP writer with separate local/central names; `starve-probe.ts`, a child-process probe).
Open bugs are `it.fails` with their id; flip them to `it` when fixed. B1-04 (worker ≠ process boundary) is deferred to M3 and not re-reported.

## Verification

| Bug | Result | Notes |
|---|---|---|
| B1-B06 | **reopened** → fixed (9178ff2, b2ec3b1, f9401c5; round 3, fixer 6: re-pack) | The scanner, caps, EOCD walk and worker hold for every canonical-name shape (merges, XFD refs, defined names, validations, `<col>`, DOCTYPE, duplicates, data descriptors, stored entries, odd extra fields, UTF-8 flag, case, backslashes, `./xl/...`, `//xl/...`). But the guard classifies entries by their **central-directory** name taken literally, while JSZip uses the **local-header** name and then resolves `.`, `..` and empty segments: B1-RA2-01. Every bomb from retest A gets past layer 1 again. Layer 2 contains all of them (too_large, main alive, next request fine), including with main's event loop blocked for 4 s. |
| B1-RA01 | **reopened** → fixed (1c7dafe; round 3, fixer 6) | The block-level regexes are linear now and all whitespace runs collapse. `inline()` was not rewritten: `\[([^\]\n]{0,500})\]…` rescans up to 500 chars from every `[`, so a 200 k README of `[` lines takes ~430 ms and a 1 MiB `.md` text file of three such sections **1.65 s** on the main thread (triage: "linear-time rewrite of the remaining markdown.ts line regexes", "< 200 ms at cap"). `![a](` / `[a](` lines (the 2,000-char `[^)\n]{0,2000}` scans) are 120–190 ms, just under. Fix: scan brackets/backticks/emphasis with one forward pass per line (match `[`→`]`→`(`→`)` with indexOf from the current position, never restarting from each start). |
| B1-RA02 | verified | All rules kept: the last of 20,000 rules still applies; no fail-open. |
| B1-RA05 | verified, with B1-RA2-05 | The budget stops a hostile file with its own warning and no "disallowed" mislabel. But it is ~10× too conservative for ordinary large files. |
| B1-RA03 | verified | `Canada / Remote US`, `Remote (EMEA) / Canada`, `US Remote / Canada`, `Toronto / Remote US` → unknown; every B1-A04 shape (`Remote US / Canada`, `Remote: US / Canada`, `Remote USA, Canada, UK`, `Remote/Canada`, …) still remote_ca; the B1-A04 "no" cases stay no. Inherent ambiguity left alone: `Remote EMEA / Canada` and `Remote US only / Canada` → remote_ca (same shape as `Remote US / Canada`). New, unrelated: B1-RA2-06. |
| B1-RA04 | verified, with B1-RA2-07 | Tags, CGJ, Hangul fillers, Mongolian FVS, plane-14 reserved code points all stripped. Arabic, Urdu, Hebrew, Devanagari (incl. nukta), Tamil, Bengali, Thai, CJK, skin-tone emoji, flags, accents and currency signs untouched. But stripping every `\p{Cf}` / Default_Ignorable also removes the ZWNJ/ZWJ that Persian and Indic spelling needs. |
| B1-RA06 | verified | Hard link to a valid workbook: read, append and ensure all refused with the hard-link message; nothing backed up (POSIX). |

Also checked, no new bug: a legitimate Excel-styled tracker (header fill/font/border, widths, date format, wrapped text, frozen header, autofilter, zebra fills, hyperlinks, conditional formatting on `G:G`, Status dropdown on `G2:G1000`) reads, appends and keeps its styling. A 5,000-row tracker passes the guard and does read + append + read well within 20 s. 4 rounds of bomb/normal on one host: every bomb fails typed and every normal request succeeds (worker restarted). Requests queued behind a dying request are not failed by it. 20 concurrent appends + 10 reads on one service: all ok, 20 distinct rows, no duplicate-ID issues. Worker with main blocked 4 s (watchdog can't sample): resourceLimits still ends it as `out_of_memory`, and the process survived 8/8 runs at 64–512 MB. Other unscanned parts within the 100 MB inflate cap (comments ×95, drawings, vml, drawing rels, tables, `<col>`, hyperlinks, conditional formats) peak at 100–300 MB in ExcelJS, under the worker budget.

## B1-RA2-01 — Zip guard and JSZip disagree on entry names: every B1-B06 bomb passes layer 1 again
- Severity: High
- Module: src/main/tracker/zip-guard.ts (`centralDirectory`, `classify`)
- Found by: retest A2 · Status: fixed (9178ff2)
- Repro: `tests/security/m1-retestA2/tracker-a2.test.ts` › "B1-RA2-01 …". JSZip 3.10 (`zipEntry.readLocalPart`) takes the file name from the **local file header**, not the central directory, and `load.js` stores it under `utils.resolve(name)`, which drops `.` and empty segments and applies `..`. The guard reads the central-directory name and matches it literally. So all of these reach ExcelJS as `xl/worksheets/sheet1.xml`, while the guard files them under `other` and never scans them:
  - central `docProps/custom.xml` + local `xl/worksheets/sheet1.xml`,
  - `xl/./worksheets/sheet1.xml`, `xl//worksheets/sheet1.xml`, `xl/a/../worksheets/sheet1.xml`, `xl/worksheets/./sheet1.xml`.
  
  The same works for `xl/./sharedStrings.xml` (600 k strings, cap 500 k) and `./xl/workbook.xml` (a whole-sheet defined name). In-process ExcelJS cost of the 1 KB `A1:AX20000` merge in a test file: 340 MB, 0.8 s. With `A1:XFD1048576` it is out of memory. Only the worker stops it now: the service returns `too_large` and main stays up (tests pass). That is the B1-04 boundary the M3 deferral assumed would never be reached ("all known bombs are already refused by the guard").
- Expected / Actual: the guard classifies (and refuses or scans) a part under the name ExcelJS will see / every retest-A bypass passes `checkZipBomb`. Fix: read the local header's name and require it to equal the central one byte for byte (refuse otherwise, as `unzip` warns). Then apply JSZip's `utils.resolve` + one leading-`/` strip before `classify`, or simply refuse any name containing a `.`/`..` segment, an empty segment or a leading `./`. A test should compare the guard's resolved names with `Object.keys((await JSZip.loadAsync(buf)).files)`.

## B1-RA2-02 — Guard does not count styles.xml or shared-string references; small files reach the worker's limits
- Severity: Medium
- Module: src/main/tracker/zip-guard.ts (no scanner for `xl/styles.xml`; `<si>` counted, runs and references not)
- Found by: retest A2 · Status: fixed (9178ff2)
- Repro: `tests/security/m1-retestA2/tracker-a2.test.ts` › "B1-RA2-02 …".
  - (a) A 14 MB file whose `xl/styles.xml` holds 90 MB of `<xf numFmtId="…"/>`, with low-entropy noise to stay under the 100:1 ratio. The guard accepts it; ExcelJS peaks at **~780 MB RSS** in 2.5 s, past the default 768 MB per-request budget. The request is killed: `too_large` on every read/append.
  - (b) A **30 KB** file where every Status cell references one shared string of 20,000 rich-text runs (`<v>0</v>`). The guard counts 1 `<si>` and 5,000 cells. `read` ≈ 1.5 s. `append` re-serializes the runs once per reference: ~12 s for 2,000 rows, and at 10 k rows × 60 k runs (115 KB) read alone is 8 s. It ends at the 30 s timeout → `too_large`, burning a core for 30 s per tracker operation.
  
  Both are contained (tests pass with `too_large`, no backup, main alive), but only by layer 2.
- Expected / Actual: the guard bounds what ExcelJS materializes from these parts too / they reach the worker's memory or time limit. Fix: scan `xl/styles.xml` with a count cap (`xf`, `numFmt`, `font`, `fill`, `border`, `dxf`, e.g. ≤ 10,000 each), cap total `<r>` runs in sharedStrings / inline strings (e.g. ≤ maxCells). Also charge each `t="s"` cell the run count of the string it references (or refuse rich-text shared strings referenced more than N times).

## B1-RA2-03 — A Status dropdown on the whole column makes the tracker "too large"
- Severity: Medium
- Module: src/main/tracker/zip-guard.ts (`dataValidation` → `validationCells > maxCells`; `strictRange` refuses `G:G`)
- Found by: retest A2 · Status: fixed (9178ff2)
- Repro: `tests/security/m1-retestA2/tracker-a2.test.ts` › "B1-RA2-03 …". The user selects the Status column (or `G2`, then Ctrl+Shift+↓) and adds a Data Validation list in Excel. Excel writes `sqref="G2:G1048576"` (or `G:G`). The guard counts 1,048,575 validation cells > 500 k (or throws on the row-less ref), so `readStatuses`/`appendApplied` fail with "Tracker.xlsx is too large to open safely" until the user removes the dropdown. That is a common edit of a tracker Rozgar itself ships with a Status dropdown. ExcelJS loads the `G2:G1048576` version in 0.45 s / ~145 MB (it expands one map entry per cell), and the `G:G` version without expanding at all.
- Expected / Actual: a single-column (or few-column) whole-column validation is accepted / refused as too_large. Fix: allow validation areas up to e.g. 2 × 1,048,576 cells (the per-cell expansion is ~140 B), or count a full-column ref as `maxRows` cells. Consider having `applyStatusValidation` compact such ranges on save.

## B1-RA2-04 — An Excel 2010+ `x14:dataValidation` makes the guard report the tracker corrupt (and back it up)
- Severity: Medium
- Module: src/main/tracker/zip-guard.ts:498-507 (`case 'dataValidation'` with `localName` stripping the `x14:` prefix)
- Found by: retest A2 · Status: fixed (9178ff2)
- Repro: `tests/security/m1-retestA2/tracker-a2.test.ts` › "B1-RA2-04 …". When a list's source is a range on another sheet, Excel writes the dropdown as `<extLst><ext …><x14:dataValidations><x14:dataValidation type="list" …><x14:formula1><xm:f>Lists!$A$1:$A$4</xm:f></x14:formula1><xm:sqref>G2:G200</xm:sqref></x14:dataValidation>…`. The range is a child element, not a `sqref` attribute. The guard treats `x14:dataValidation` as `dataValidation`, finds no `sqref` attribute and throws `Corrupt`. The service copies the file to `Tracker.backup-…` and reports "could not be read (it may be damaged or password-protected)". ExcelJS loads the file fine (it ignores the x14 extension).
- Expected / Actual: read normally / `corrupt` plus a backup on every operation. Fix: only count un-prefixed `dataValidation` (main namespace), or parse `xm:sqref` text for the x14 form; never `Corrupt` on a missing attribute of an extension element.

## B1-RA2-05 — robots.txt work budget stops crawls on ordinary ≥128 KiB files after ~25–100 ms of real work
- Severity: Low
- Module: src/main/ingest/robots.ts:23 (`ROBOTS_WORK_BUDGET`), :139 (charge per rule)
- Found by: retest A2 · Status: fixed (c875bc7)
- Repro: `tests/security/m1-retestA2/parsers-a2.test.ts` › "B1-RA2-05 …". Ordinary directory rules (`Disallow: /abcd/efgh/`, 0–10 % `/*x=` wildcards) checked against 1,000 links (a 50-page crawl's queue cap):
  - 64 KiB: fine,
  - 128 KiB: exhausted after ~980 links,
  - 256 KiB: ~530,
  - 500 KiB: ~250–290.
  
  The whole run up to exhaustion takes 30–50 ms: every rule is charged `1 + prefix length` per link although `startsWith` fails on the first differing char. The crawl then stops with "robots.txt … is too complex". RFC 9309 asks crawlers to handle 500 KiB.
- Expected / Actual: an ordinary robots file up to the 512 KiB cap never exhausts the budget for a 50-page crawl / large ordinary files stop the crawl early. Fix: charge plain prefix rules a constant (or `min(prefix, commonPrefix + 1)`), or index plain rules by first path segment. Or raise the budget ~10× (1 G ≈ 0.5 s worst case).

## B1-RA2-06 — Free-text phrases before a province become the city ("Must Reside, BC")
- Severity: Low
- Module: src/main/pipeline/location.ts:207-224 (`groupPlace`: an `unknown` token followed by a province is taken as the city)
- Found by: retest A2 · Status: fixed (c875bc7)
- Repro: `tests/security/m1-retestA2/parsers-a2.test.ts` › "B1-RA2-06 …":
  - `Remote - Canada (must reside in BC)` → city "Must Reside", BC,
  - `Remote, must live in ON` → "Must Live",
  - `Canada - Remote (Eastern time zone, ON or QC)` → "Eastern Zone",
  - `Remote - open to candidates in AB` → "Open To Candidates".
  
  These are shown as the job's city and used by city filters. (Pre-existing builder logic, not a round-2 regression. Related: `Remote (BC residents only)` → canada `unknown`.)
- Expected / Actual: city null (province kept) / a made-up city name. Fix: accept an unknown token as a city only if it looks like a place name (1–3 capitalized words in the original text, no stop words like *must, in, to, only, preferred, time, zone, candidates, residents*).

## B1-RA2-07 — Ingestion cleaning deletes the ZWNJ/ZWJ that Persian and Indic spelling needs
- Severity: Low
- Module: src/main/ingest/sanitize.ts:31 (`INVISIBLE`: `\p{Cf}`, `\p{Default_Ignorable_Code_Point}`)
- Found by: retest A2 · Status: fixed (c875bc7)
- Repro: `tests/security/m1-retestA2/parsers-a2.test.ts` › "B1-RA2-07 …". Each of these changes letters or rendering, not just invisible formatting:
  - Persian `می‌خواهم` (ZWNJ),
  - Sinhala `ශ්‍රී ලංකා` ("Sri Lanka"; the ZWJ forms the rakaaraansaya),
  - Malayalam chillu `ന്‍`,
  - Devanagari half-form `क्‍ष`.
  
  The B1-A07 triage ("strip all Cf") considered only emoji ZWJ; emoji ZWJ sequences, VS16, keycaps, CJK ideographic variation selectors and tag-flag emoji are also split/flattened (accepted there). Low: resumes/READMEs for Canadian jobs rarely contain these, but names and project titles can.
- Expected / Actual: a single U+200C/U+200D between two letters/marks of the same script (Arabic, Indic, Sinhala) is kept; runs and any other position are stripped (so it can't carry a zero-width bit stream) / always stripped.

## Notes
1. `\p{Cn}` depends on the runtime's Unicode version: Electron 45 has Unicode 17.0, Node 23 (Vitest) 16.0. Code points assigned after the shipped Electron's Unicode version are deleted (e.g. U+1FAEA is kept in the app, deleted under Vitest). That's acceptable, but tests that touch newly assigned characters will differ between Vitest and the app.
2. GFM table separator cells with a single dash (`|-|:-:|`) aren't recognized (`-{2,}`), so `- | :-:` leaks into the text. Cosmetic.
3. The main-thread guard inflates up to 100 MB per tracker operation; on legit trackers it's milliseconds. With B1-RA2-01 fixed, the guard (not the worker) is again the thing that keeps the B1-04 boundary theoretical.
