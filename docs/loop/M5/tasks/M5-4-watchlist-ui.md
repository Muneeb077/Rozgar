# M5-4 — Watchlist screen + alerts UI (builder card)

**Spec:** M5 README; the M5-0 IPC contracts; the existing renderer (`src/renderer/src/ui/`, `routes.tsx`, `screens/*`: follow their components, CSS tokens, accessibility patterns and tests exactly. No new UI library).

## Deliverables

### 1. Route `watchlist`
- New nav item **"Watchlist"**, placed after the Review queue in the nav order.
- Its badge shows `summary.unreadAlerts`, using the same mechanism as the existing count badge.

### 2. Alerts section (top of the screen, shown when there are unread alerts)
- **Each alert card shows:**
  - company name, and province · city
  - "Careers page changed · {relative time}"
  - up to 10 new lines, as plain text; never render HTML
- **Actions:**
  - **Open careers page** (`watchlist.openPage`, opens in the default browser)
  - **Dismiss**
  - a header **Dismiss all**
- Dismissed alerts stay reachable through a "Show dismissed" toggle.

### 3. Companies section
- **Paged table** (cursor paging, 50 per page).
- **Columns:** Name · Province / City · Watching (e.g. "Greenhouse board", "Workday board", "Careers page") · Status (OK / Needs review: reason in plain words / Unreachable / Off) · Last checked.
- **Filters:** search box (debounced), Province, Watching type, Status. The counts in the totals come from `watchlist.list`.
- **Row actions:**
  - on/off switch (`watchlist.update`)
  - **Edit link**: a text field plus Save. Main re-classifies; show the resulting mode.
  - **Open page**
  - **Use job board** when `suggestedBoard` exists ("This page embeds a Greenhouse board, so Rozgar can read its jobs directly"; `watchlist.acceptSuggestion`)
- **Plain-language reason text** for every `WATCH_STATUS_REASONS` value, e.g. `needs_javascript` → "This page loads its jobs with JavaScript, so Rozgar can't read it. Open it yourself, or paste a direct job-board link." Unit-test that every reason has a text.

### 4. Import flow
- An **Import companies…** button (`watchlist.importPick`) opens a preview dialog with:
  - file name, sheets read, total rows, distinct links
  - **Job boards Rozgar will read:** total, plus a per-ATS breakdown
  - **Careers pages Rozgar will watch for changes:** count
  - **Already in Rozgar (will be updated):** count; **Duplicates merged:** count
  - **Needs your review:** a scrollable list grouped by reason, with a checkbox per row ("include anyway") and a select-all per reason; plus a short explanation per reason
  - **Not verified (off):** count, with a checkbox "Turn these on too" (default off)
- **Import** (`watchlist.importCommit`) → a result toast with the counts; the table refreshes.
- **Cancel** discards the preview.
- The dialog must stay responsive with 2,000 review rows. Use simple windowing if the existing list components don't handle that.

### 5. Settings → Watchlist section
- "Check careers pages" switch
- interval select: 12 h / daily / every 2 days / weekly
- extra keywords (chips input, max 50)
- "Check now" button

Follow the existing Settings section patterns.

### 6. Empty state
When there are no companies, explain in one short paragraph what the watchlist does, then show the Import button.

## Acceptance
- **Unit tests (Testing Library):** filters and paging, row actions, the preview dialog (counts, review selections sent as row ids, include-off), the reason texts, alert rendering escapes HTML, the badge.
- **E2E (`tests/e2e/m5-4-*.spec.ts`, through the net guard):** stubbed import dialog returns a synthetic `.xlsx` fixture → preview → import → table shows the rows → toggle one off → edit a link → mock watcher run creates an alert → badge shows 1 → open page (external-open stubbed) → dismiss → badge clears.
- **Full `npm run test:e2e` green.** You own full e2e in wave B; M5-3 runs only its own specs.
- `npm run check` and `npm run test:security` green.

**Files owned:**
- `src/renderer/src/screens/watchlist/**` (new)
- `routes.tsx`, nav badge wiring in `App.tsx`
- the watchlist section in `screens/settings/**`
- `screens.css` (append-only block for watchlist; keep the user's baseline CSS lines untouched)
- e2e seam stubs for the import dialog / external open, if missing (`src/main/e2e-build*`, watchlist only)
- `tests/unit/renderer/m5-4/**`, `tests/e2e/m5-4-*.spec.ts`, `tests/fixtures/m5-4/**`

**Not yours:** main-side behaviour, contracts.
