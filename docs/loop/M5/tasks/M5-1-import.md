# M5-1 — Import: parse, classify, preview, commit (builder card)

**Spec:** M5 README (facts about the real files!), the M5-0 contracts, SYSTEM_DESIGN §2 (registry growth, budgets), SECURITY §4 (untrusted input).

## Deliverables

### 1. URL classifier
Extend `src/main/sources/board-slug.ts`: `detectBoard` / `DetectedBoard` cover all seven API types. Host checks stay exact-suffix, and the existing three keep working.

| ATS | URL forms to recognise | What to extract |
|---|---|---|
| SmartRecruiters | `jobs.smartrecruiters.com/{Company}[/…]`, `careers.smartrecruiters.com/{Company}`, `jobs.smartrecruiters.com/oneclick-ui/company/{Company}/…` | company identifier (original case kept in `boardRef`) |
| Workable | `apply.workable.com/{account}/…`, `{account}.workable.com/…` (not `www`) | account |
| Recruitee | `{slug}.recruitee.com/…` | slug |
| Workday | `{tenant}.wd{N}.myworkdayjobs.com/[{locale}/]{Site}[/…]` | tenant, N, site, through M5-0's `workdayBoard` (locale = `xx-XX` / `xx_XX`, skipped) |

- **Never** match `doc.workday.com`, `www.workday.com`, or any other `workday.com` host that is not `*.myworkdayjobs.com`.
- **`classifyCareersUrl(url, hint)`** (new, pure) returns one of:
  - `{ mode: 'board', atsType, boardSlug, boardRef }`
  - `{ mode: 'page', url }`, where an `http:` URL is upgraded to `https:`
  - `{ mode: 'review', reason }`
- **Rules for `review`:**
  - no or invalid URL → `no_link`
  - job-aggregator hosts → `job_aggregator`. These are never watched: linkedin.com, indeed.*, glassdoor.*, ziprecruiter, monster, workopolis, jobbank.gc.ca, talent.com, simplyhired.
  - a small data list (`junk-rules.ts`) of known non-careers hosts and paths → `not_a_careers_page`:
    - `doc.workday.com`
    - `azure.microsoft.com/*/resources/*`
    - path segments `blog(s)`, `case-study`, `job-search-tips`, `resources`, `contact`, `news`, `press`
    - file extensions `.xlsx/.xls/.csv/.pdf/.doc(x)/.zip`

  Prefer false "review" over a false "page". The user can include review rows by hand.
- Extend `boardsFromJobs` in `src/main/sources/index.ts` to the new types. Aggregator apply URLs then grow the registry for them too, through the existing budget path. Keep the current behaviour for the three old types.

### 2. Spreadsheet parsing (new `src/main/watchlist/import/`)
- Run it out of the main thread, the same way the tracker runs ExcelJS (`src/main/tracker/excel-host.ts`, the utilityProcess pattern). Reuse the host if you can; don't fork a second copy of the pattern.
- **Limits:**
  - file ≤ 25 MB; `.xlsx`, `.csv` or `.tsv` only (check magic bytes, not just the extension)
  - ≤ 30 sheets, ≤ 60,000 data rows
  - every cell is converted to text and capped at 2,000 chars
  - formulas use their cached value and are never evaluated
- **Header detection:** case- and space-insensitive aliases in the first 5 rows. A sheet without the required columns is skipped with a reason.
  - **Name** (required): "Company Name", "Company", "Name", "Employer"
  - **Careers link**: "Careers / Job Board Link", "Careers URL", "Careers", "Job Board", "Jobs URL"
  - **Website**: "Website", "URL", "Site"
  - **Province**: "Province", "Prov", "Region"
  - **City**
  - **Link type**: "Link Type", "ATS"
  - **Tech jobs found**: "Tech Jobs Found"
- **Sheet choice** (README facts):
  - Skip sheets named like "Summary".
  - If an `All` sheet exists, skip the per-province sheets whose rows are all in `All`. Compare by row content, not by name.
  - Always read sheets named like "not verified". Their rows are planned **off**.
- **Normalising values:**
  - Province is normalised to a 2-letter code: full names → codes, unknown → null.
  - Names are trimmed; the leading space in `' PYTHIAN SERVICES INC.'` goes.
- **Rows without a careers link:** use the website as a `page` candidate with reason `no_link` → review. Don't watch a home page silently.

### 3. Dedupe and merge (preview, no writes)
- **Board rows** dedupe on `(atsType, boardSlug)`. Keep one company. Name: prefer the name whose `companyNameKey` is closest to the slug, otherwise the first. Count the rest as `duplicates`.
- **Page rows** dedupe on a normalised URL: lower-case host, `www.` dropped for comparison only, no trailing slash, no fragment, tracking query params removed.
- **One page URL shared by ≥ 3 different name keys** → all of them go to review with `shared_link`. These are usually wrong matches, like the Azure example.
- **Rows matching a company already in the registry** (same board, or same page URL, or same name key on a slug-less row) count as `alreadyKnown`. On commit they **merge**: fill empty province, city, website and careersUrl. Never change `discoveredVia`, `enabled`, or an archived state.

### 4. Preview and commit service + IPC handlers (`watchlist.importPick` / `watchlist.importCommit`)
- **`pick`:**
  - Main opens the dialog (inject `dialog`, the way the tracker folder picker does).
  - Parse, classify, dedupe, then keep the parsed result in memory under a random token. One pending import at a time; it is dropped after 30 min or when the next pick happens.
  - Return the `ImportPreview`.
  - The full path is never sent to the renderer and never logged; the basename only.
- **`commit`:**
  - One DB transaction. Insert an `import_batch` row.
  - Insert or merge companies:
    - API boards → `watchMode 'board'`.
    - Pages → `watchMode 'page'`.
    - Review rows the user ticked in `includeRowIds` → `page` with `watchStatus 'needs_review'` and their reason.
    - Off rows → `enabled false`, unless `includeOff`.
    - `discoveredVia 'import'`.
  - The import **bypasses the per-run growth budget** (`MAX_NEW_BOARDS_PER_RUN`, `MAX_BOARD_BACKLOG`). The user confirmed it. Document this in `registry.ts` and SYSTEM_DESIGN §2.
  - Return `ImportResult`.
  - Running the same import twice adds nothing new: everything shows as `alreadyKnown`.
- **`watchlist.update`:**
  - If `careersUrl` changes, re-classify it (a page may become a board).
  - `enabled` toggles.
  - Return the entry.
- **`watchlist.list`:** filters and paging per M5-0.
- **`watchlist.acceptSuggestion`:** switches the company to the suggested board (`watch_page.suggested_*`, filled by M5-3).
- **`watchlist.summary`.**

### 5. Real-file dry run
- Add `scripts/dev/import-dry-run.mjs <file>…`, or a Vitest spec that runs only when `ROZGAR_IMPORT_DRY_RUN` is set. It parses and classifies with **no DB writes and no network**, and prints counts by mode, ATS and reason, plus 20 review samples per reason.
- Run it on both of the user's files (paths in the README). Paste the output in your final report.
- The output must not be committed; print it to stdout only.
- Expected ballpark:
  - about 620 old-type boards, about 560 new-type boards (before dedupe), about 2.4k pages;
  - the Azure and `doc.workday.com` rows in review;
  - about 600 off.

  Explain any large difference.

## Acceptance
- **Unit tests for `classifyCareersUrl` and `detectBoard`:** every form above, plus hostile URLs:
  - `myworkdayjobs.com.evil.com`, `evil-recruitee.com`, `recruitee.com.evil.com`
  - `javascript:`, `file:`, `data:`
  - IP literals, credentials, IDN look-alikes
  - 5,000-char URLs
- **Parser tests with synthetic workbooks** (built in the test with ExcelJS):
  - alias headers, header on row 3, the All + per-province duplicate layout, a "Not Verified" sheet
  - CSV with BOM, quoted commas, formula cells, a 60,001-row cap, a wrong file type renamed to `.xlsx`
- **Integration test:** pick (stubbed dialog) → preview counts → commit → registry rows → second import shows everything as `alreadyKnown` → discovery's board query returns the new enabled boards (all seven types) and no page rows.
- `npm run check` and `npm run test:security` green.
- **Full `npm run test:e2e` green.** You own full e2e in wave A.

**Files owned:**
- `src/main/watchlist/import/**` and `src/main/watchlist/service.ts` (list, update, summary, suggestion parts)
- `src/main/watchlist/handlers.ts` (import / list / update / summary / acceptSuggestion)
- `src/main/sources/board-slug.ts`, the new `src/main/sources/junk-rules.ts`, `boardsFromJobs` in `src/main/sources/index.ts`
- registry budget docs in `src/main/discovery/registry.ts` (comments plus a bypass flag only)
- the tracker ExcelJS host, only if a generic parse entry point is needed
- the watchlist wiring block in `src/main/index.ts`
- `scripts/dev/import-dry-run.mjs`
- `docs/SYSTEM_DESIGN.md` §2 (import paragraph)
- `tests/{unit,integration,security}/m5-1/**`

**Not yours:** the adapters (M5-2), the watcher (M5-3), the renderer (M5-4), `discovery/service.ts` beyond what the M5-0 repo query already gives.
