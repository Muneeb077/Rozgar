# M5-0 notes for later cards (from the M5-0 builder, b7b9d3f)

- **IPC channels have one dot**, because the preload splits on the first dot. They are `watchlist.importPick`, `importCommit`, `list`, `update`, `acceptSuggestion`, `alertsList`, `alertsDismiss`, `checkNow`, `openPage`, `summary`.
  - Stubs are in `src/main/ipc/watchlist-stubs.ts` (`registerWatchlistStubs`, called at the start of `registerCoreHandlers` in `src/main/index.ts`). They throw `IpcNotImplementedError`. Assigning a real handler to the same key replaces the stub.
  - M5-1 owns importPick, importCommit, list, update, acceptSuggestion and summary. M5-3 owns alertsList, alertsDismiss, checkNow and openPage.
  - Renderer: `window.rozgar.watchlist.*`.
- **Contract helpers** (`company.ts`):
  - `smartRecruitersBoard(id)` and `workdayBoard(tenant, n, site)` return `{boardSlug, boardRef}` or null.
  - `parseWorkdaySlug(slug, ref)`, `boardApiHost(ats, slug)`.
  - `POLLED_ATS_TYPES`, `PolledAtsTypeSchema`, `isPolledAtsType`.
  - The import result type is named `WatchlistImportResult` (it also returns `batchId`). `WatchUrlSchema` accepts http and https, public hosts only.
  - Extra fields on `WatchAlert`: province and city. Extra fields on the preview: `offSample` (≤ 50) and `totals`.
- **CompanyRepo:**
  - `insertWatched`, `updateWatch`, `fillEmpty` (fills only null fields), `findEmployer(nameKey)`, `findBoard(ats, slug)`, `upsertBoard(s)` (with `boardRef`), `listWatchlist()`.
  - There is **no paging query**: M5-1 builds the `list` cursor itself.
  - Old discovery rows have `watch_mode = 'board'` even without a slug. Scope the watchlist to rows that have a slug or a careersUrl.
- **Discovery:** `companies.listActiveBoards(ats)` → `{id, name, atsType, slug, ref}`. It returns enabled, board-mode, non-archived rows with a slug. `BoardAtsType` in `discovery/service.ts` still lists only the old three types; M5-2 widens it. The `// M5-2` stubs are in `NORMALIZERS` and in the renderer's `labels.ts` and `settings/model.ts`.
- **Watch repos** (`createWatchlistRepos(orm)` → `{pages, alerts, imports, robots}`):
  - `pages`: `get` / `getMany` / `save(companyId, partial)` (lines capped at 3000) / `remove`.
  - `alerts`: `insert`, `latestOpen(companyId)`, `update`, `list({includeDismissed, limit, beforeId})`, `dismiss(ids, at)`, `dismissAll`, `unreadCount`, `unreadByCompany`.
  - `imports`: `create({fileName (basename only), counts})`, `setCounts`.
  - `robots`: `get` / `put` / `prune`.
  - `watch_page` has an extra `suggested_ref` column. Its `last_status` is the HTTP status as an integer.
- **Settings:** `settings.watchlist = {pageChecksEnabled, pageCheckIntervalHours, extraKeywords}`. `store.ts` gained the upgrade step `withNewSources`, which fills in defaults for the new sources in an old saved discovery section.
- **Migration 0010** is hand-edited: `ALTER TABLE ADD` instead of a company-table rebuild, because `company` is a foreign-key parent. `company.import_batch_id` has no foreign key.
- **The new sources default to on.** Until M5-2 lands, a discovery run reports "6 of 10".

## From M5-1 (import), merged as part of the wave-A merge
- **`importPick`** returns the preview or `{cancelled:true}`. Errors come back as `FAILED`, with a message the user can read as-is: wrong type, >25 MB, too many rows or sheets, unreadable, no company columns, expired.
- **The preview:**
  - `reviewRows` holds at most 2,000 rows. Every review row has `plannedMode 'page'` and `plannedAts 'other'`. Reasons are `not_a_careers_page` and `shared_link` (plus `no_link` and `job_aggregator`).
  - `offSample` holds at most 50 rows.
- **Commit:** `{token, includeRowIds, includeOff}`. The token can be used once and expires after 30 min. A new pick replaces it.
- **`list`:**
  - The cursor is opaque (`o:<n>`) and the list is ordered by name.
  - `totals.matching` honours the filters. The other totals count the whole watchlist.
  - `q` matches the name or the careers URL.
- **`update`:**
  - Can fail with `FAILED`: "Another company … already uses that job board", or a page conflict when another page has the same name.
  - A new link is re-classified. That clears the `watch_page` baseline (`pages.remove`). `acceptSuggestion` clears it as well.
- **Watcher targets:** `watchMode='page'`, enabled, not archived, `careersUrl` not null. Always fetch the https form of `careersUrl`. No host is pre-allowed, so use `withAllowedHosts` per request.
- **The watchlist service takes `lastWatcherRunAt?: () => string | null`.** It is wired in M5-1's block in `index.ts`, currently null; M5-3 connects it.
- **`tests/e2e/app.spec.ts`** asserts NOT_IMPLEMENTED on `alertsList`. M5-3 must update that once it lands.
- **Many review links are `{x}.bamboohr.com/js/embed.js`.** These could be rewritten to `{x}.bamboohr.com/careers` later.

## From M5-3 (watcher), merged after M5-1
- **Notice:** `kind 'info'`, id `watchlist_alerts:<ISO>`. The AppNotice contract has no link field, so the UI treats ids that start with `watchlist_alerts:` as links to the `watchlist` route. At most one notice per run, and it replaces the older ones.
- **`alertsList`:**
  - Newest first, with an opaque cursor `a<id>`.
  - An alert merged within 24 h puts its newer lines first and moves `detectedAt` to the merge time.
- **`alertsDismiss`** returns `{dismissed}`: the number that were still undismissed.
- **`openPage`:**
  - Opens the https form of the stored careersUrl through `app.openExternal` (confirms unknown hosts).
  - Returns `{opened:false}` if the user declines.
  - Throws "This company has no careers page link." when there is none.
- **`checkNow` returns `{started:false}`** both when a run is already going and when the company is not an enabled page. The contract can't tell the two apart.
- **`summary`:**
  - Both M5-1 and M5-3 register a handler. In `index.ts` the watcher's handler is registered last, so it is the live one; its `lastRunAt` falls back to the newest `watch_page.last_checked_at`.
  - M5-1's service gets `lastWatcherRunAt: () => watcher.lastRunAt()`.
  - Duplicate → a fixer should keep one.
- **Statuses the watcher sets:**
  - `ok`
  - `needs_review` with one of: `redirects_elsewhere`, `robots_disallowed`, `no_https`, `needs_javascript`, `too_large`, `not_html`, `job_aggregator`
  - `unreachable` after 5 failures in a row
- **Keywords:** `AI` and `IT` are case-sensitive. "development" is not a keyword.
- **The redirect target host is only logged, not stored.** There is no column for it.
- **e2e:** the watcher uses `seams.http` when it is present. An alert needs two `checkNow` calls with different content, because the first call is the baseline.

## From Fixer F (Tester A functional cluster)
- **`watchlist.summary` has one handler:** M5-1's `service.summary()` (same `needsReview` scope as the `list` totals). Its `lastRunAt` is `watcher.lastRunAt()`. `alerts-handlers.ts` no longer registers it, and `WatcherStore.needsReviewCount` is gone.
- **`watcher.lastRunAt()`** is the last finished *full* run. Before one, it is the newest `watch_page.last_checked_at` as it was before any one-company check of this process. A one-company Check now never counts (B5-A08).
- **Alert merge:** a merge keeps the alert's first `detectedAt` (the 24 h window counts from when it was raised), and `latestOpen` orders by id. A merge that would go past 10 lines starts a new alert instead (B5-A06).
- **Review reasons:** `src/main/watchlist/reasons.ts`. The watcher sets and clears only its own reasons. A check never changes an import reason (`shared_link`, `not_a_careers_page`, `no_link`, `job_aggregator`, or any reason added later, e.g. `unconfirmed_board`). `watchlist.update` with the same link clears an import reason and un-archives; a new link also un-archives (`CompanyWatchPatch.archivedAt`).
- **Dismissing the last unread alert** resolves `watchlist_alerts:*` (`registerWatchlistAlertHandlers` takes `notices`).
- **Archived entries** show "Gone" (`StatusCell`, `data-testid="status-gone"`) with the switch disabled.
