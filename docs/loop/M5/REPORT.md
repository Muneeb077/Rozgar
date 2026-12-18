# M5 — Company watchlist: report

**Status:** built, tested and fixed. Waiting for the user's review.

**Final suites on `m5-work`:**
- `npm run check`: 271 files, 7,885 passed, 1 expected-fail (B5-A10, deferred)
- `npm run test:security`: 114 files, 4,785 passed
- `npm run test:e2e`: 233 passed, 86 skipped (opt-in packaged specs)

## What M5 adds
- **Import** (Watchlist → Import companies…): reads an XLSX, CSV or TSV the user picks. It classifies every link and shows a preview. Nothing is saved until the user confirms.
  - Each link becomes an API job board, a careers page, or a "needs review" row.
  - Duplicates and the per-province copies of the same rows are folded together.
  - "Not Verified" rows come in switched off.
  - Parsing runs in the existing ExcelJS utility process, never on main.
- **Four new job-board sources:** SmartRecruiters, Workable, Recruitee and Workday. They sit alongside Greenhouse, Lever and Ashby, and all four are **prepare-only**.
  - Details are fetched only for new postings, with caps per board and per run.
  - Recruitee and Workday hosts are allowed for that run only, built from strict patterns.
- **Careers-page watcher:**
  - Runs daily by default and can be switched on or off in Settings → Watchlist.
  - Fetches each page through the hardened HTTP client and respects robots.txt.
  - Alerts only on **new lines with tech keywords**. No AI, no JavaScript, and no raw HTML is stored.
  - Detects job boards embedded in a page and offers "Use job board".
- **Watchlist screen:** alerts, a company table with filters and paging, a per-company dialog (on/off, edit link, open page, use job board), the import preview, and a badge in the nav.
- **Migrations:** `0010_m5_0_watchlist` and `0011_m5_fix_unconfirmed_board`. Both add columns in place, with no `company` table rebuild. Both were tested on databases that already held data.

## Dry run on the user's two spreadsheets (read-only)
| Category | Count |
|---|---|
| Rows | 4,308 |
| Distinct links | 3,201 |
| Duplicates folded | 904 |
| **Job boards** | **543** (Greenhouse 185, Workday 180, SmartRecruiters 68, Ashby 61, Lever 31, Workable 13, Recruitee 5) |
| **Careers pages** | **2,562** |
| **Needs review** | **299** (`not_a_careers_page` 121, `shared_link` 178) |
| **Off** (Not Verified) | 370, plus 142 Not Verified rows in review |

Fixer S added more junk rules after this run, so the review count will be a little higher now.

## Bugs
- Tester A found 13 and Tester B found 7.
- 18 are fixed. B5-A04 is wontfix: it is intended behaviour. **B5-A10 is deferred:** 3 Ashby board names that contain a space stay watched as careers pages. Fixing it needs `BoardRefSchema` widened.
- 0 open Critical or High.

## Decisions taken during M5 (orchestrator)
- **IPC channel names have one dot** (`watchlist.importPick`, …), because the preload splits names on the first dot.
- **Boards found in Adzuna or Jooble job ads:**
  - Fixed-host types (Greenhouse, Lever, Ashby, SmartRecruiters, Workable) still grow enabled.
  - **Recruitee and Workday** boards are added **switched off** with reason "Found in a job ad" (B5-B02). One click turns them on.
- **A CSV containing a NUL byte anywhere is refused.**
- **Import review reasons stay visible after successful checks.** Re-saving the link clears them.
- **Alerts:** the 24 h merge window counts from when the alert was created. More than 10 lines starts a new alert.
- **Archived (404) companies** show as "Gone". Saving a new link un-archives them.
- **Keywords:** "AI" and "IT" match only in capitals. "development" is not a keyword.
- **Shortcuts:** Watchlist is ⌘6, so ⌘1–5 open the same screens as before.

## Known limits / later
- B5-A10: Ashby board names that contain spaces.
- When a page redirects to another site, only the target host is logged. There is no column to store it.
- `checkNow` cannot tell "already running" apart from "not a page company".
- A page with an import review reason never becomes `unreachable`. It is checked on every run.
- BambooHR `…/js/embed.js` links could be rewritten automatically to `{x}.bamboohr.com/careers`.
- A BambooHR API adapter is not in M5, per the user's decision.
- The first watcher run after setup finishes can be up to 15 min late.
