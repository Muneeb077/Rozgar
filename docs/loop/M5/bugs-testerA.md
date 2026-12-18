# M5 bugs — Tester A (functional + e2e), round 1

Every reproducible bug has an expected-fail test (`it.fails` / `test.fail`) naming its id. A fixer
flips it to a normal test when the bug is fixed.

Test files:
- `tests/integration/m5-testerA/import.test.ts`
- `tests/integration/m5-testerA/watcher.test.ts`
- `tests/integration/m5-testerA/discovery.test.ts`
- `tests/unit/m5-testerA/classify-and-settings.test.ts`
- `tests/e2e/m5-testerA-watchlist.spec.ts`

## B5-A01 — Two `watchlist.summary` handlers that count `needsReview` differently
- Severity: Low
- Module: src/main/watchlist (service.ts `summary`), src/main/watcher/store.ts (`needsReviewCount`), src/main/index.ts
- Found by: Tester A · Status: fixed (344c69f)
- Repro: `tests/integration/m5-testerA/import.test.ts` › "B5-A01 (duplicate summary handlers)". Import a row with no link and no website, plus a not-a-careers-page row; tick both; archive one.
- Expected / Actual: one handler, and the same number as `watchlist.list` → `totals.needsReview`. Actually M5-1's handler and the table say 2. The live handler (M5-3's, registered last) says 0, because it leaves out archived companies and imported companies without a slug or careers URL. Today nothing in the UI shows `summary.needsReview`, so the impact is small. Keep one handler with one scope rule.

## B5-A02 — The watcher fetches job aggregators that the importer already flagged as `job_aggregator`
- Severity: Medium
- Module: src/main/watcher/hosts.ts (`NEVER_FETCH_DOMAINS`) vs src/main/sources/junk-rules.ts (`AGGREGATOR_HOSTS`, `AGGREGATOR_LABELS`)
- Found by: Tester A · Status: fixed (ca0f0a0)
- Repro: `tests/integration/m5-testerA/watcher.test.ts` › "B5-A02". The user ticks a `job_aggregator` review row ("include anyway"), or pastes such a link in Edit link. The row's host is one of `eluta.ca`, `ziprecruiter.ca`, `indeed.co.uk`, `careerbuilder.ca`, `adzuna.*`, `jooble.org` or `guichetemplois.gc.ca`. Then a watcher run starts.
- Expected / Actual: aggregators are never watched (README user decision). Actually the watcher's list is shorter than the classifier's, so these hosts are fetched. Fix: share one aggregator predicate, or never fetch a company whose reason is `job_aggregator`.

## B5-A03 — A re-import merges every ticked shared-link company into the first one
- Severity: Low
- Module: src/main/watchlist/import (index.ts `commit` / plan.ts `knownId`, matching by page URL first)
- Found by: Tester A · Status: fixed (344c69f)
- Repro: `import.test.ts` › "B5-A03". Three different companies share one link. Tick all three and import, then import the same file again.
- Expected / Actual: the re-import changes nothing. Actually all three entries match the first company by URL, and `fillEmpty` copies Beta's city into Alpha.

## B5-A04 — A board row does not merge into the slug-less registry employer of the same name
- Severity: Low (the spec wording is ambiguous)
- Module: src/main/watchlist/import/plan.ts (`knownId` for boards looks only at `(atsType, slug)`)
- Found by: Tester A · Status: wontfix (old slug-less aggregator employers are outside the watchlist scope; a board row creating its own company is intended)
- Repro: `import.test.ts` › "B5-A04". The registry has a Job Bank employer named "Iceberg Data". The import has a Recruitee board row with the same name.
- Expected / Actual: `alreadyKnown` 1, and one company. Actually `alreadyKnown` is 0 and a second company with the same name key is created. M5-1 §3 says "same name key on a slug-less row". If that means the registry row, this is a bug.

## B5-A05 — A review reason from the import is erased by the first successful check
- Severity: Medium
- Module: src/main/watcher/service.ts (`statusAfterSuccess` / `applyOutcome`)
- Found by: Tester A · Status: fixed (344c69f)
- Repro: `watcher.test.ts` › "B5-A05". An imported page is `needs_review` with reason `shared_link` (the same applies to `not_a_careers_page`, `no_link` and `job_aggregator`). The user ticked it "include anyway". Then a check succeeds.
- Expected / Actual: the reason stays until the user edits the link. These reasons are about which company the link belongs to, not about whether the page can be fetched. Actually the status becomes `ok` with no reason. The company drops out of "Needs review" and the warning is lost.

## B5-A06 — Alert merging: the window slides, and older unread lines are dropped
- Severity: Medium
- Module: src/main/watcher/service.ts (`recordAlert`), src/main/watcher/diff.ts (`mergeAlertLines`)
- Found by: Tester A · Status: fixed (344c69f)
- Repro: `watcher.test.ts` › both "B5-A06" tests.
  - A page with a tech change every 20 h keeps one alert for 80 h and more, because each merge moves `detectedAt`.
  - An open alert with 8 lines, merged with 4 new lines, keeps only 10. Two unread tech lines are lost, and no second alert is made.
- Expected / Actual: M5-3 §5 says merge "if an undismissed alert … is under 24 h old". The age should count from when the alert was first raised, and merging must not drop unread lines: start a new alert when the merged alert would exceed 10 lines. Actually the window is sliding and lines are lost.

## B5-A07 — A page flagged `needs_javascript` still raises alerts (observation)
- Severity: Low
- Module: src/main/watcher/service.ts; reason text in src/renderer/src/screens/watchlist/model.ts
- Found by: Tester A · Status: fixed (d9bc94a)
- Repro: `watcher.test.ts` › "B5-A07 (observation)". A short page (fewer than 15 lines) gets the status `needs_javascript`. One more line, "Senior Backend Developer", then raises an alert. This is the M5-4 builder's observation.
- Expected / Actual: this is consistent with the M5-3 card, which only sets the status and keeps the hash and lines, so diffs continue. But the UI then shows an alert for a company whose reason says "Rozgar can't read it". Either soften the reason text when lines were read, or skip alerts while the page is `needs_javascript`. The test documents the current behaviour and passes.

## B5-A08 — After a restart, a one-company check postpones the overdue scheduled run
- Severity: Low
- Module: src/main/watcher/service.ts (`lastRunAt` and `lastFinished` include one-company checks), src/main/watcher/schedule.ts (`lastMs`)
- Found by: Tester A · Status: fixed (344c69f)
- Repro: `watcher.test.ts` › "B5-A08". The last check before the restart was 23 h ago, so the full run is due in 1 h. The user clicks Check on one company.
- Expected / Actual: the full run still starts about 1 h later. Actually the one-company check sets `lastFinished`. `lastStartedAt` is null after a restart, so the scheduler uses `lastFinished` and the next full run moves out by 24 h. `store.lastCheckedAt()` (the newest page check) has the same effect.

## B5-A09 — The watcher scheduler wakes every second while a run is overdue but may not start
- Severity: Medium
- Module: src/main/watcher/schedule.ts (`arm`)
- Found by: Tester A · Status: fixed (344c69f)
- Repro: `watcher.test.ts` › "B5-A09". Switch page checks off with a run already due, then advance 5 minutes: about 300 timer wake-ups. The same happens until first-run setup is finished (`ready()` false; with no page ever checked the run is always overdue).
- Expected / Actual: the comment says "look again at the latest after `maxTimerMs`", which is at most one wake-up per 15 min. Actually `wait` is 0 once the run is due, so `Math.max(delay, 1_000)` re-arms every second, forever. That costs CPU and battery on a laptop.

## B5-A10 — An Ashby board whose name has a space is classified as a careers page
- Severity: Medium
- Module: src/main/sources/board-slug.ts (`detectBoard` → `validSlug` for `jobs.ashbyhq.com`)
- Found by: Tester A · Status: deferred to after M5 (needs a BoardRefSchema contract change; 3 real boards stay watched as careers pages meanwhile)
- Repro: `tests/unit/m5-testerA/classify-and-settings.test.ts` › "B5-A10". `https://jobs.ashbyhq.com/Acme%20Labs` and `https://jobs.ashbyhq.com/Acme Cyber/embed`. The real-file dry run has 3 such rows.
- Expected / Actual: an Ashby board. Actually `page`. The watcher then fetches an Ashby single-page app, which almost certainly ends as `needs_javascript`. Edit link cannot fix it, because the same classifier runs again.
- Fixer S: **blocked on a contract change.** `BoardSlugSchema` (`[a-z0-9._-]`) and `BoardRefSchema` (`[A-Za-z0-9_-]`) both refuse a space, so the original name `Acme Labs` cannot be stored in `boardRef` the way SmartRecruiters / Workday do. Needs an orchestrator decision: widen `BoardRefSchema` (or add an Ashby-only ref schema allowing inner single spaces) plus a slug mapping for Ashby; then `detectBoard` keeps the decoded name as the ref and the Ashby adapter puts `encodeURIComponent(ref ?? slug)` in the posting-API path. Not changed in this round.

## B5-A11 — Junk rules miss common non-careers links (they become watched pages)
- Severity: Low
- Module: src/main/sources/junk-rules.ts, src/main/sources/board-slug.ts (`isJunk`)
- Found by: Tester A · Status: fixed (d9bc94a)
- Repro: `classify-and-settings.test.ts` › "B5-A11". `…/contact.htm`, `…/contact-1`, `www.icims.com/legal/privacy-notice-website/` (the vendor's own site), `login.<company>.…`, `cloud.google.com/solutions/…`. The dry run has examples of each shape.
- Expected / Actual: review (`not_a_careers_page`), because the card prefers a false review. Actually `page`.

## B5-A12 — The "N careers pages have new tech mentions" notice stays after the alerts are dismissed
- Severity: Low
- Module: src/main/watchlist/alerts-handlers.ts (`alertsDismiss`), src/main/watcher/service.ts (notice)
- Found by: Tester A · Status: fixed (344c69f)
- Repro: `tests/e2e/m5-testerA-watchlist.spec.ts` › "B5-A12". A run creates an alert and the notice. Dismiss all the alerts, then focus the window.
- Expected / Actual: the notice is resolved when no unread alerts are left. Actually it stays until the user dismisses it separately.

## B5-A13 — An archived company looks "OK" on the watchlist, and a new link never revives it
- Severity: Medium
- Module: src/main/watchlist/service.ts (`update`), src/renderer/src/screens/watchlist (status cell ignores `archivedAt`)
- Found by: Tester A · Status: fixed (344c69f)
- Repro: `import.test.ts` › "B5-A13". An imported Recruitee board answers 404 and is archived. The user edits the link to the new board.
- Expected / Actual: the table shows the company as gone, and saving a new link un-archives it, because the user gave a new link. Actually the row shows "OK" with its switch on, `update` keeps `archivedAt`, and the board is never polled again. The same holds for archived pages.

---

## Real-file dry run (read-only; examples here are paraphrased shapes, not copied rows)
- **Counts match the M5-1 report:**
  - AB file: `All` read, 4 province sheets skipped as duplicates, `Summary` skipped, 815 rows.
  - BC/ON file: `All` and Not Verified read, 3,493 rows.
  - Plan: 543 boards, 2,562 pages, 299 review (121 `not_a_careers_page`, 178 `shared_link`), 904 duplicates folded, 370 off (6 boards, 364 pages).
- **Missed ATS boards:** 3 Ashby links with a space in the board name (B5-A10).
- **Junk classified as `page`:**
  - a few `…/contact.htm` and `…/contact-1` paths, an ATS vendor's privacy page, a cloud-provider product page, and 2 `login` hosts or paths (B5-A11);
  - several `/about` and `/about-us` pages with no careers path (company home or "about" pages). These are left alone for now; it is a judgement call.
- **Script and asset links** (`career-site.js`, `widget.js`, `recruitment.js`, a `.png`) correctly go to review.
