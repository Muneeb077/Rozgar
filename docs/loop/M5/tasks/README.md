# M5 — Company watchlist

**Milestone work branch:** `m5-work` (rule 0: `git merge --ff-only m5-work`).
Read `docs/loop/WORKFLOW.md` (incl. *Commit policy*), `docs/SYSTEM_DESIGN.md` §2 (company registry, discovery), §5.2 (outbound allowlist), `docs/SECURITY.md` §4.9 (network), `docs/loop/M4/REPORT.md`, then your card.

`m5-work` starts with one commit, "Baseline: user's uncommitted applications work". It is the user's own unfinished work. Do not change, revert or "fix" it. It is not part of M5.

**Goal:** the user scraped about 4,300 Canadian companies that may hire tech roles into two spreadsheets. The user can import them, and Rozgar keeps watching each company's own careers site:
- **Job boards with a public API** are polled like today's boards: Greenhouse, Lever, Ashby (existing), plus SmartRecruiters, Workable, Recruitee and Workday (new in M5).
- **Every other link** gets **change alerts only**: company-built careers pages, iCIMS, Taleo, SuccessFactors, Dayforce, UKG, Oracle, BambooHR, ADP, and so on. Rozgar fetches the page and notices new lines that mention tech roles. It tells the user ("Acme's careers page has new tech mentions: 'Senior Backend Developer'") and links to the page. No AI extraction. No job is created from a change alert.

**M5 exit:**
- The importer reads both real spreadsheets (dry run, no network) with the expected counts.
- Imported boards of all seven API types poll in discovery against mocks.
- The change watcher runs against local mock pages.
- The Watchlist screen works end to end in e2e.
- 0 open Critical/High; `npm run check`, `npm run test:security` and `npm run test:e2e` are all green.

## User decisions for M5 (2026-12-04 / 2026-12-08)
- **No LinkedIn at all.** No scraping and no reading LinkedIn emails. Never add a LinkedIn host.
- **New API adapters:** SmartRecruiters, Workable, Recruitee (public JSON), and Workday (the CXS JSON endpoint the careers site itself uses). All four are **prepare-only** for apply: not in `FILLABLE_ATS_TYPES`, so there is no form filling.
- **Custom careers pages = change alerts only.** No AI and no listing extraction.
- **The company list comes from an in-app import** (XLSX or CSV the user picks), not a file bundled in the repo. The user's files are `../canada_companies_AB_MB_NL_NS.xlsx` and `../canada_companies_BC_ON_tech_only.xlsx`, i.e. in the folder that contains the repo (one level above it). They are real data: **read-only, never copied into the repo, fixtures or logs.** Fixtures are synthetic.
- **The import is shown as a preview and confirmed by the user.** Rows on the "Not Verified" sheet, or in a sheet whose name contains "not verified", come in switched off.
- **The other ATS types stay change-alerts for now:** SuccessFactors, Dayforce, UKG, Oracle, BambooHR and the rest. A BambooHR adapter may come later; it is not in M5.

## Facts about the real files (analysed 2026-12-08)
- **Columns:** `Company Name, Province, City, Source, Corporation #, Website, Careers / Job Board Link, Link Type, [Total Open Jobs, Tech Jobs Found, Sample Tech Roles], Checked At`.
- **Sheets:**
  - AB file: `All`, plus one sheet per province (duplicates of `All`), plus `Summary`.
  - BC/ON file: `British Columbia`, `Ontario`, `Not Verified (page unreachable)`, plus `All` (= BC + ON), plus `Summary`.
  - The importer must not double count. Use `All` when present, otherwise the per-province sheets; always read the "Not Verified" sheet; skip `Summary`. Rows are deduped anyway (see below).
- **Size:** 4,307 data rows across `All`(AB) + BC + ON + Not Verified, and about 3,216 distinct links. 408 links are shared by more than one company: subsidiaries, and same-name junk.
- **Link Type counts:**

  | Link Type | Rows |
  |---|---|
  | careers_page | 2391 |
  | greenhouse | 478 |
  | workday | 326 |
  | smartrecruiters | 205 |
  | successfactors | 151 |
  | dayforce | 146 |
  | ashby | 106 |
  | ukg | 81 |
  | oracle | 73 |
  | bamboohr | 67 |
  | adp | 43 |
  | lever | 40 |
  | icims | 40 |
  | jazzhr | 24 |
  | workable | 23 |
  | recruitee | 5 |
  | ~20 more types | fewer than 20 each |

- **Don't trust the "Link Type" column.** Classify from the URL itself. The column is a hint only.
- **Junk to catch:**
  - `doc.workday.com/...course-manuals...` is labelled `workday`.
  - `azure.microsoft.com/en-ca/resources/students/` is shared by five "Azure ___ Ltd." companies.
  - Other bad paths: `.../job-search-tips/`, `.../case-study/...`, `.../contact/`, a `.xlsx` file, `.../blogs/...`.
- **SmartRecruiters and Workable links** are sometimes single-job links rather than board links, e.g. `jobs.smartrecruiters.com/oneclick-ui/company/BantrelCo1/job/...` and `cntral.workable.com/j/...`. Extract the company identifier.
- **Workday links** look like `https://{tenant}.wd{N}.myworkdayjobs.com/[{locale}/]{Site}`. The site name has mixed case (`AltaGas`, `Careers`).
- **Plain `http://` links** exist. The HTTP client is https-only.

## Cards
| Card | Wave | Depends on |
|---|---|---|
| [M5-0 Contracts, schema, migration](M5-0-contracts.md) | 0 | — |
| [M5-1 Import: parse, classify, preview, commit](M5-1-import.md) | A | M5-0 merged |
| [M5-2 New board adapters: SmartRecruiters, Workable, Recruitee, Workday](M5-2-adapters.md) | A | M5-0 merged |
| [M5-3 Careers-page change watcher](M5-3-watcher.md) | B | wave A merged |
| [M5-4 Watchlist screen + alerts UI](M5-4-watchlist-ui.md) | B | wave A merged |

After the builds: Tester A (functional + e2e) ‖ Tester B (security: SSRF, allowlist growth, hostile spreadsheets and pages), then fixers, then the M5 report.

## Contract changes
M5-0 makes **all** of M5's contract changes, so the later cards can run in parallel. From wave A on, contracts are frozen again: stop and report instead.

## Shared rules (all M5 cards)
- These are the same as M3/M4:
  - one folder per module;
  - injected Electron APIs;
  - no real network in tests (recorded or synthetic fixtures only, all hosts mocked);
  - no secrets and no real personal data in the repo;
  - pin new dependencies exactly and justify them;
  - all three suites green;
  - every e2e spec launches through `tests/e2e/net-guard.ts`.
- **Network safety stays as strict as before.** Every request goes through the existing `HttpClient` (https only, public addresses only, DNS pinning, size/time caps). A new host is only reachable because:
  - an adapter adds a **fixed** API host (`api.smartrecruiters.com`, `apply.workable.com`); or
  - a host comes from a company row the user confirmed (an import row, or a board the user turned on in the Watchlist), added through `withAllowedHosts` **for that run only**.

  Fix B5-B02: a per-company-host board (Recruitee, Workday) found in an aggregator job ad joins the registry **switched off** (`enabled = false`, `needs_review` / `unconfirmed_board`). It is never polled until the user turns it on in the Watchlist, which sets it back to `ok`. Fixed-host boards (Greenhouse, Lever, Ashby, SmartRecruiters, Workable) still grow enabled within the growth budget.

  Nothing ever widens `DEFAULT_ALLOWED_HOSTS` with wildcards. Never weaken the client to make a test pass. Report instead.
- **Be polite to sites.** Per host: concurrency 1 plus a delay. Overall: bounded concurrency. Respect `Retry-After`. Use the existing User-Agent.
- **Only one agent runs the full e2e suite at a time.** Wave A: **M5-1 owns full e2e.** Wave B: **M5-4 owns full e2e.** Other cards run only their own specs with `--workers=1`.
- **`src/main/index.ts`:** edit only the wiring block of the module your card owns.
- **Migrations:** only M5-0 adds one (`0010_m5_0_watchlist`). If another card needs a column, stop and report.
- **Never click Submit/Apply, and never send email.**
