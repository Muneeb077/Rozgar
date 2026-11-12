# M1 — Retest A findings (Fixer 1 round 1: ingest, pipeline, sources, tracker)

Scope: B1-A01…A08, B1-B01, B1-B06, B1-B07 (commits f8c6ad4, 3cc52cd, e66391e, 06bed22, 13cb6b4).
Tests: `tests/security/m1-retestA/fixer1-parsers.test.ts`, `tests/security/m1-retestA/fixer1-files.test.ts`.
Open bugs are `it.fails` with their id; flip them to `it` when fixed.

## Verification

| Bug | Result | Notes |
|---|---|---|
| B1-A01 | verified | `looksLikeSpaShell` is linear on more 3 MiB shapes; detection semantics kept (and `data-id`, `rooted` no longer false-positive). |
| B1-A02 | verified | ATX heading fix holds. Same bug class still in `markdown.ts`: see B1-RA01. |
| B1-A03 | verified | Suffix stripping is trailing-only; no false merges for Co-operators, Inc. Labs, Limited Brands, Co-op, Bell / Bell Canada. |
| B1-A04 | verified | Triage cases give `remote_ca`; "Remote US (Canada office later)", "Remote US; Canada excluded" stay `no`. One new false positive: B1-RA03. |
| B1-A05 | verified | Re-imports idempotent; adding real bullets later replaces the summary in place; the summary renders LaTeX-escaped, the README/body stays out. |
| B1-A06 | verified | FIFO, symlink to FIFO, socket and `/dev/null` link refused; regular files read in full with `O_NONBLOCK`. |
| B1-A07 | verified | Tags, VS, PUA (all planes), bidi and all Cf stripped; letters/CJK/emoji/RTL kept. Gap: B1-RA04. |
| B1-A08 | verified | The compiled matcher agrees with the old glob on 30,000 random pairs; queue cap before robots. New: B1-RA02 (fail open), B1-RA05 (budget too tight). |
| B1-B01 | verified | `stripTags` equals the old repeated regex on 20,000 random strings over a wider alphabet; 11 more 1 MB shapes stay in time; legitimate `<`/`>` text kept. |
| B1-B06 | **reopened** → fixed (71aeacf, a42e76d) → **reopened** (retest A2, B1-RA2-01) → fixed (9178ff2; round 3 re-pack) | Guard bypassable five ways (worksheet names, EOCD count, mergeCells, far-right refs, sharedStrings); details in `bugs-testerB.md`. |
| B1-B07 | verified | Symlinked tracker refused; planted symlink at the backup name not followed. Hard-link variant: B1-RA06. |

## B1-RA01 — Markdown line regexes are still O(n²) on Unicode whitespace runs (~0.75 s per 1 MiB .md file)
- Severity: Medium
- Module: src/main/ingest/markdown.ts:51, :54 (with src/main/pipeline/html.ts `normalizeWhitespace`)
- Found by: retest A · Status: fixed (1c7dafe; round 3, fixer 6: `inline()` is a set of linear scanners) — was **reopened** (retest A2: block regexes are linear now, but `inline()` was not rewritten — `\[([^\]\n]{0,500})\]` rescans from every `[`: a 200 k README of `[` lines ≈ 430 ms, a 1 MiB `.md` text file ≈ 1.65 s; `tests/security/m1-retestA2/parsers-a2.test.ts` › "B1-RA01 (reopened)"). Was fixed (c3a857d)
- Repro: `tests/security/m1-retestA/fixer1-parsers.test.ts` › "B1-RA01 …". `block()` runs `/\s+#+\s*$/` (unanchored) and the table-separator regex (`-{2,}:?\s*(…)*\|?\s*$`, two adjacent `\s*`) on every line. `normalizeWhitespace` collapses ASCII/NBSP/U+2000–200A runs but not U+1680 (Ogham space mark) or U+2028/U+2029, which `\s` matches. Lines are capped at 2,000 chars, so each costs ~2 M steps: a 1 MiB `.md` text file with three projects whose bodies are `a` + 1,990×U+2028 + `b` lines takes 760 ms; a 200 k README of `|` + `"  "`×999 lines takes 390 ms (GitHub READMEs are capped at 64 KiB, ~120 ms each, per repository).
- Expected / Actual: under 200 ms at the cap (triage: all parsers linear) / 0.4–0.8 s on the main thread. Fix: fold every `\s`-class character (`[\s   ]`) to a space in `normalizeWhitespace`, and strip a trailing `#` run / match table separators with plain scans like `atxHeadingText`.

## B1-RA02 — robots.txt rule cap drops Disallow rules (fails open)
- Severity: Low
- Module: src/main/ingest/robots.ts:110-114
- Found by: retest A · Status: fixed (c3a857d)
- Repro: `tests/security/m1-retestA/fixer1-parsers.test.ts` › "B1-RA02 …". 1,000 `Allow: /blog/<n>/` lines then `Disallow: /private/`: the first 1,000 distinct rules are kept and the rest silently ignored, so `/private/cv.html` is allowed and fetched. The fixer's own test asserts this ("beyond the cap: ignored").
- Expected / Actual: a robots.txt the parser cannot fully honour fails closed (SECURITY: respect robots.txt) / the crawler reads pages the site disallowed. Fix: on overflow return `DISALLOW_ALL` with a warning, or keep every `Disallow` (they only make the answer stricter) and cap only the `Allow` rules.

## B1-RA03 — "Canada / Remote US" becomes remote_ca
- Severity: Low
- Module: src/main/pipeline/location.ts:270-280
- Found by: retest A · Status: fixed (c3a857d)
- Repro: `tests/security/m1-retestA/fixer1-parsers.test.ts` › "B1-RA03 …". The B1-A04 rule marks remote_ca whenever *any* group has the remote keyword and every Canadian group is only the country. In "Canada / Remote US" the remote keyword belongs to the US option and Canada is listed as its own unspecified location; before the fix this was `unknown`. "Remote (EMEA) / Canada" also becomes remote_ca.
- Expected / Actual: `unknown` (or remote only when the remote keyword precedes / prefixes the list that contains Canada, as in "Remote US/Canada") / `remote_ca`, so a remote-only filter shows a job that may require an office in Canada.

## B1-RA04 — Other default-ignorable code points survive ingestion cleaning
- Severity: Low
- Module: src/main/ingest/sanitize.ts:28 (`INVISIBLE`)
- Found by: retest A · Status: fixed (c3a857d)
- Repro: `tests/security/m1-retestA/fixer1-parsers.test.ts` › "B1-RA04 …". Kept today: Mongolian free variation selectors U+180B–180D, U+180F (variation selectors, as in the B1-A07 triage), U+034F combining grapheme joiner, Hangul fillers U+115F/U+1160/U+3164/U+FFA0, U+17B4/17B5, and the unassigned plane-14 code points U+E0080–E00FF / U+E01F0–E0FFF next to the tag block. All render as nothing and are still read by tokenizers (same smuggling channel as tag characters).
- Expected / Actual: stripped / kept. Fix: add `\p{Default_Ignorable_Code_Point}` to the class (it covers these plus everything already listed except PUA and controls).

## B1-RA05 — robots work budget fails closed on a normal large robots.txt and reports it as "disallowed"
- Severity: Low
- Module: src/main/ingest/robots.ts:18, :124-128
- Found by: retest A · Status: fixed (c3a857d)
- Repro: `tests/security/m1-retestA/fixer1-parsers.test.ts` › "B1-RA05 …". `ROBOTS_WORK_BUDGET` (20 M) is charged `path.length + pattern.length` per rule per link, whether or not the rule matches. With 601 ordinary rules and 150-char paths it runs out after ~170 links; a 50-page crawl checks up to 1,000 links (the default 8 pages: 160). From then on every link counts as disallowed and the user sees "skipped N page(s) that robots.txt disallows", which is not true.
- Expected / Actual: ordinary robots files never hit the budget (the actual matcher is linear, so the budget can be ~10× larger, or charged only for wildcard rules), and a budget stop gets its own warning / pages silently skipped with a misleading message.

## B1-RA06 — A hard-linked Tracker.xlsx is copied into the backup (B1-B07 variant)
- Severity: Low
- Module: src/main/tracker/service.ts:337-370, src/main/tracker/fs.ts:75-92
- Found by: retest A · Status: fixed (a42e76d)
- Repro: `tests/security/m1-retestA/fixer1-files.test.ts` › "B1-RA06 …" (POSIX). `ln ~/secret <folder>/Tracker.xlsx`: `lstat` sees a regular file (nlink 2), the guard/ExcelJS fail, and `backUp()` writes the target's bytes to `Tracker.backup-<date>.xlsx` in the (possibly cloud-synced) folder.
- Expected / Actual: a tracker file with `nlink > 1` is refused like a symlink (or never backed up) / the linked file's content is copied next to the tracker. Needs someone who can create a hard link on the same volume, hence Low.

## Notes
1. **Escaped tag-shaped text is dropped** (unchanged by the fix): `C&lt;T&gt;` → decoded to `C<T>` → stripped as markup, so "Experience with List&lt;T&gt;" loses `<T>`. Same as before B1-B01; it is the price of re-stripping decoded markup.
2. **B1-B06 severity:** the mergeCells shape turns a 7 KB file into an uncatchable OOM crash of the main process on every tracker operation (`readStatuses`, `appendApplied`). Worth considering High.
3. **Portfolio item count:** `maxItems` now counts projects only, so a portfolio import can return up to 2 × `maxItems` items (projects + summary bullets). Harmless today (no contract cap on candidates).
4. Billion-laughs in a worksheet, ZIP64 markers, prepended junk, and many 1 MB entries under the ratio threshold are all handled (tests added).
