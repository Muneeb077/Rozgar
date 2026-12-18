# M5-0 — Contracts, schema, migration (builder card)

**Spec:** M5 README (read it all first); SYSTEM_DESIGN §2 (company registry), §4 (data model), §5.1 (IPC).
**Why first:** every M5 card builds on these types. Get the shapes right and keep the logic thin. Later cards implement the behaviour.

## Deliverables

### 1. `src/shared/contracts/company.ts`
- **`ATS_TYPES`** gains `'smartrecruiters'`, `'workable'` and `'recruitee'`. `workday` and `other` already exist. `FILLABLE_ATS_TYPES` is **unchanged**, so all new types are prepare-only.
- **`COMPANY_DISCOVERY_ORIGINS`** gains `'import'`.
- **`WATCH_MODES = ['board', 'page']`**:
  - `board`: the company has an API job board that discovery polls.
  - `page`: change alerts on `careersUrl`.
- **`WATCH_STATUSES = ['ok', 'needs_review', 'unreachable']`**, plus a short machine reason enum `WATCH_STATUS_REASONS`. At least:
  - `no_link`
  - `not_a_careers_page`
  - `shared_link`
  - `job_aggregator`
  - `no_https`
  - `redirects_elsewhere`
  - `needs_javascript`
  - `robots_disallowed`
  - `http_error`
  - `too_large`
  - `not_html`
- **`CompanySchema` gains these fields:**

  | Field | Type | Notes |
  |---|---|---|
  | `boardRef` | `string \| null` | The original-case identifier an API needs when it differs from the lower-case `boardSlug`: the Workday site, or the SmartRecruiters company identifier. |
  | `careersUrl` | `string \| null` | An http(s) URL ≤ 2048 chars, no credentials. |
  | `website` | `string \| null` | Same rules as `careersUrl`. |
  | `province` | `string \| null` | A 2-letter code. |
  | `city` | `string \| null` | |
  | `linkTypeHint` | `string \| null` | The spreadsheet's raw "Link Type", ≤ 40 chars. |
  | `watchMode` | `WatchMode` | |
  | `enabled` | `boolean` | Separate from `archivedAt`: "off" is the user's choice, while archived means gone or 404. |
  | `watchStatus` | `WatchStatus` | |
  | `watchStatusReason` | `reason \| null` | |
  | `importBatchId` | `Id \| null` | |

- **Board identity, written down in a doc comment so the M5-1 and M5-2 builders agree:**

  | ATS | `boardSlug` (lower case, unique per ATS) | `boardRef` | API host |
  |---|---|---|---|
  | greenhouse / lever / ashby | as today | null | fixed (existing) |
  | smartrecruiters | company identifier, lower-cased | company identifier, original case | `api.smartrecruiters.com` |
  | workable | account subdomain | null | `apply.workable.com` |
  | recruitee | company subdomain (`^[a-z0-9][a-z0-9-]{0,62}$`) | null | `{slug}.recruitee.com` |
  | workday | `{tenant}.wd{N}.{site lower-cased}` | site, original case | `{tenant}.wd{N}.myworkdayjobs.com` |

  Add pure helpers with unit tests:
  - `workdayBoard(tenant, n, site)` → `{ boardSlug, boardRef }`
  - `parseWorkdaySlug(slug, ref)` → `{ tenant, n, site, host }`, or null
  - `boardApiHost(atsType, slug)` → host or null

  Each helper validates strictly: tenant `^[a-z0-9][a-z0-9-]{0,62}$`, N `1..999`, site `^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$`. `BoardSlugSchema` already allows dots.

### 2. `src/shared/contracts/job.ts`
`SOURCE_IDS` gains `'smartrecruiters'`, `'workable'`, `'recruitee'` and `'workday'`. Fix every exhaustive `Record<SourceId, …>`. A stub that returns `null` or an empty list is fine for M5-2 to fill in. Mark each stub with `// M5-2`.

### 3. Watch data contracts (new `src/shared/contracts/watchlist.ts`)
- **`WatchlistEntry`**: the company's watch fields, plus `lastCheckedAt`, `unreadAlerts` and `suggestedBoard: { atsType, boardSlug } | null`.
- **`WatchAlert`**:
  - `id`, `companyId`, `companyName`, `url`, `detectedAt`
  - `lines`: string[], max 10 entries of ≤ 200 chars each
  - `dismissedAt`
- **`ImportPreview`**:
  - `token`: an opaque random id; main keeps the parsed rows; the renderer never sends rows back
  - `fileName`: the basename only
  - `sheetsRead`, `totalRows`, `distinctLinks`
  - `counts`: `{ board: Record<AtsType, n>, page, needsReview, off, duplicates, alreadyKnown }`
  - `reviewRows`: ≤ 2000 entries of `{ rowId, name, province, url | null, reason, plannedMode, plannedAts }`
  - `offRows` count, plus a sample
- **`ImportCommitRequest`**: `{ token, includeRowIds: rowId[] (review rows the user ticks), includeOff: boolean }`
- **`ImportResult`**: counts of added, merged, skipped and off.
- **`WatchlistQuery`**:
  - filters: `province?`, `mode?`, `atsType?`, `status?`, `enabled?`, `q?`
  - paging: `limit` 1..200, `cursor`
- **`WatchlistUpdate`**: `{ companyId, enabled?, careersUrl? }`. A new URL is re-classified by main (M5-1).
- **`SettingsSchema` gains `watchlist`**, with `.prefault({})`, and `SettingsPatchSchema` accepts it:
  - `pageChecksEnabled`: boolean, default true
  - `pageCheckIntervalHours`: int 12..168, default 24
  - `extraKeywords`: string[], max 50, each 2..40 chars

### 4. IPC (`ipc-channels.ts`, `ipc.ts`)
Zod in and out, following the existing patterns exactly. No channel takes a file path or a URL to fetch.

| Channel | Does |
|---|---|
| `watchlist.importPick` | Main shows the open dialog (.xlsx/.csv), parses, returns `ImportPreview \| { cancelled: true }` |
| `watchlist.importCommit` | `ImportCommitRequest` → `ImportResult` |
| `watchlist.list` | `WatchlistQuery` → `{ entries, nextCursor, totals }` |
| `watchlist.update` | `WatchlistUpdate` → `WatchlistEntry` |
| `watchlist.acceptSuggestion` | `{ companyId }` → `WatchlistEntry` (switch page → suggested board) |
| `watchlist.alertsList` | `{ includeDismissed?, limit, cursor }` |
| `watchlist.alertsDismiss` | `{ ids: Id[] (≤ 500) } \| { all: true }` |
| `watchlist.checkNow` | `{ companyId? }` → `{ started: boolean }` |
| `watchlist.openPage` | `{ companyId }`: main opens that company's stored `careersUrl` through `external-links.ts`. The renderer never passes the URL. |
| `watchlist.summary` | `{ unreadAlerts, needsReview, lastRunAt }`, for the nav badge |

Register handlers that throw `not implemented` where the next cards fill them in, so the router and contract tests pass now.

### 5. DB: `schema.ts` + generated migration `0010_m5_0_watchlist`
- **`company`** gains the new columns.
  - Defaults keep every existing row valid: `watch_mode 'board'`, `enabled 1`, `watch_status 'ok'`.
  - Add CHECKs for the enums.
  - Add an index for `(enabled, watch_mode)`.
- **`import_batch`**: `id`, `file_name`, `imported_at`, `counts_json`.
- **`watch_page`**:
  - `company_id` (PK, FK cascade), `url`
  - `etag`, `last_modified`
  - `content_hash`, `lines_json` (cap enforced in code)
  - `last_checked_at`, `last_status`
  - `consecutive_failures`
  - `suggested_ats`, `suggested_slug`
- **`watch_alert`**:
  - `id`, `company_id` (FK cascade), `url`, `detected_at`
  - `lines_json`, `dismissed_at`
  - an index on `(dismissed_at, detected_at)`
- **`robots_cache`**: `host` PK, `fetched_at`, `rules_json`.
- **Repos (`src/main/repos/`):**
  - Extend `CompanyRepo` so that **the query discovery uses to pick boards returns only `enabled = 1 AND watch_mode = 'board' AND archived_at IS NULL`**. Prove it with a test.
  - Add thin repos for `watch_page`, `watch_alert`, `import_batch` and `robots_cache`, with basic tests.
- The existing data-export and wipe code must include or clear the new tables. Check `src/main/db/export.ts` and `wipe.ts` and extend them.

## Acceptance
- `npm run check` is green, with new contract and repo tests.
- `npm run test:security` is green.
- The migration applies on a fresh DB and on a DB at `0009` that already holds companies (old rows → board / enabled / ok).
- Targeted e2e smoke: the app starts (`--workers=1`, startup spec only).

**Files owned:**
- `src/shared/contracts/**`
- `src/main/db/schema.ts`, `src/main/db/migrations/**`, `src/main/db/export.ts`, `src/main/db/wipe.ts`
- `src/main/repos/**`
- `src/main/ipc/**`: registration and stubs only
- the `Record<SourceId,…>` stubs in `src/main/sources/index.ts` and wherever else they are needed (`// M5-2`)
- `tests/{unit,integration}/m5-0/**`, plus updates to existing contract/router tests

**Not yours:** any behaviour (import, adapters, watcher, UI).
