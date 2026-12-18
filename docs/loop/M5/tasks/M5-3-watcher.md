# M5-3 — Careers-page change watcher (builder card)

**Spec:** M5 README (user decision: change alerts only, no AI extraction); M5-0 contracts and tables; SECURITY §4.9 (network); the existing `src/main/scheduler/`, `src/main/app-notices/`, and the HTML-to-text code used by `src/main/pipeline/` (reuse it; don't add a parser dependency without justification).

## Deliverables (new `src/main/watcher/`)

### 1. When the watcher runs
- A scheduled run every `settings.watchlist.pageCheckIntervalHours` (default 24) when `pageChecksEnabled` is on.
- Add it to the scheduler like discovery: no run before onboarding is finished (B3-A04 rule), plus catch-up after sleep.
- `watchlist.checkNow` (all pages, or one `companyId`) starts the same run.
- A run already in progress is never doubled.

### 2. Which pages are checked
- Enabled `page`-mode companies that are not archived, oldest `last_checked_at` first.
- `unreachable` pages are checked only once every 7 days.
- Each run has a time budget: 30 min or 1,500 pages. The next run continues from where this one stopped.

### 3. Fetching (always through the existing `HttpClient`; never a browser, never JS)
- The host of `careersUrl` is added with `withAllowedHosts` for that request only. All the client's protections stay on: https only, public addresses only, DNS pinning, caps.
- **Per request:**
  - GET, `Accept: text/html`, timeout 20 s, max 2 MB (`too_large`).
  - A non-HTML content type → `not_html`.
  - Send `If-None-Match` / `If-Modified-Since` from the stored validators. A `304` means unchanged.
- **Redirects:** allowed only to the same host, or to its `www.`/apex twin.
  - Anything else: stop, status `needs_review` / `redirects_elsewhere`, and store only the target **host**. Don't fetch it. The user can paste the new link in the Watchlist screen.
  - If the redirect target is a known ATS board (run `detectBoard` on the Location), store it as `suggested_ats` / `suggested_slug` instead.
- **Original `http:` links:** they were upgraded at import. If https fails with a TLS or connection error → `needs_review` / `no_https`.
- **robots.txt:**
  - Fetched once per host (cached 7 days in `robots_cache`).
  - Respect `Disallow` for `User-agent: *` and `Rozgar`: skip the page → `needs_review` / `robots_disallowed`.
  - If robots.txt is unreachable or answers 404, the page is allowed.
  - Parse it with a small hand-written parser and tests (cap 100 KB).
- **Politeness:** per-host concurrency 1 with ≥ 2 s spacing, global concurrency 6, `Retry-After` respected.

### 4. Extracting text
- Remove `script`, `style`, `noscript`, `svg`, `template`, `iframe`, `nav`, `header`, `footer`, and elements whose class or id contains `cookie`, `consent` or `banner`.
- Then: visible text plus link texts → lines. Collapse whitespace, decode entities, NFKC.
- Keep lines of 3..200 chars. Drop lines that are only dates, numbers or "x days ago" (strip relative-date fragments first, so a re-dated posting is not "new").
- Dedupe, then cap at 3,000 lines.
- **Board hint:** run `detectBoard` over every `href` and `src`, including iframes before they are removed. The first API-board match is stored as the suggestion (`suggested_ats` / `suggested_slug`), so many custom pages that embed Greenhouse, Lever, Workable and the like can be upgraded with one click.
- **JavaScript-only shells:** fewer than 15 lines, or none mentioning jobs/careers/positions, → status `needs_review` / `needs_javascript`, unless a board suggestion was found. Still store the hash.

### 5. Diff and alerts
- **The first successful check is the baseline.** It stores the lines and creates no alert.
- **Later checks:**
  - `added = newLines − oldLines` (exact set after normalising).
  - `techLines` = added lines that match the tech keyword list plus `extraKeywords`, minus noise.
  - The keyword list lives in `keywords.ts` as data and matches whole words, case-insensitively. Include at least: engineer, developer, programmer, software, devops, SRE, data (scientist|engineer|analyst), machine learning, ML, AI, cloud, QA, test automation, full[- ]stack, front[- ]end, back[- ]end, mobile, iOS, Android, security, IT (as a whole word, uppercase), sysadmin, architect, product (manager|owner), UX/UI, database, network, embedded, firmware.
  - Noise: lines containing "cookie", "©", "privacy", "newsletter", or a line that matches only "IT" inside a sentence like "it is". The `IT` match is case-sensitive.
- **If `techLines` is not empty:** insert one `watch_alert` with up to 10 lines (≤ 200 chars each). If an undismissed alert for the same company is under 24 h old, merge into it rather than adding a second.
- **Storage:** store the new lines and hash. Never store raw HTML.
- **Failures:** `consecutive_failures` +1. At 5 → `unreachable`. Any success resets it to 0 and sets `ok`, unless a review reason applies.

### 6. Notices
- At the end of a run with new alerts, add one app notice through `app-notices`: "N careers pages have new tech mentions". It opens the Watchlist route; the route id comes from M5-4's README entry, `watchlist`.
- No OS notification spam: one notice per run at most.
- `watchlist.summary.lastRunAt` is updated.

### 7. Wiring and handlers
- Scheduler block and `checkNow` handler in `src/main/index.ts`, watcher block only.
- `watchlist.alertsList` / `alertsDismiss` and `watchlist.openPage` (through `external-links.ts`, using the stored URL only).

### 8. Logging
Host and status only. No page text and no full URLs with query strings in logs.

## Acceptance
- **Unit tests:**
  - robots parser
  - text extraction (fixtures: plain careers page, WordPress-style page, JS shell, page with a Greenhouse embed iframe, cookie banner, relative dates)
  - keyword matching, including the "IT" vs "it" cases
  - diff, baseline (no alert), merge window
  - failure counting and the unreachable back-off
- **Integration:** a run over 30 synthetic pages with a mock `HttpClient`:
  - redirects (same host, www twin, elsewhere, to an ATS)
  - 304, 404, 500, timeout, too large, non-HTML
  - robots disallow
  - time budget and continue-next-run
  - no request ever made for a disabled or board-mode company
- **Security tests (`tests/security/m5-3/`):**
  - a careers URL that resolves to a private address is blocked
  - a redirect to `localhost` or a private IP is refused
  - a host added for one request is not reachable from another request or another client
  - a 2 MB+ body is cut off
  - HTML with `<script>` never executes, and the text extraction is linear-time on hostile nesting (100k nested tags)
- `npm run check` and `npm run test:security` green. Targeted e2e only (`--workers=1`, `tests/e2e/m5-3-*.spec.ts` if any).

**Files owned:**
- `src/main/watcher/**`
- the watcher block in `src/main/scheduler/setup.ts` and `src/main/index.ts`
- the alert/openPage handlers in `src/main/watchlist/handlers.ts`. Coordinate by adding a separate `alerts-handlers.ts` if M5-1's file is in use.
- `docs/SYSTEM_DESIGN.md` (a short "Careers-page watcher" subsection)
- `tests/{unit,integration,security}/m5-3/**`, `tests/fixtures/m5-3/**`

**Not yours:** import, adapters, renderer, contracts.
