# M5 bugs — Tester B (security)

Every bug has an `it.fails` test under `tests/security/m5-testerB/` that names its id. A fixer flips it
to `it` when the fix lands.

## B5-B01 — Recruitee posting and apply links can point to any host
- Severity: High
- Module: src/main/sources/recruitee.ts (`normalizeRecruitee`)
- Found by: Tester B · Status: fixed (4c1c7fe)
- Repro: `tests/security/m5-testerB/adapters.test.ts` › "B5-B01". Give an offer `careers_url` and `careers_apply_url` of `https://evil.example/phish`.
- Expected / Actual: the posting and apply URLs stay on `{slug}.recruitee.com`, as the other three new adapters already do (`urlOnHost`). Actually both values are taken as-is. The only check is `toPostingUrl` (https, public host). A hostile or compromised board then shows and opens an apply link on a foreign host. The external-link confirmation dialog shows the host, which helps a little, but the job's stored `url` and `applyUrl` are foreign.

## B5-B02 — Aggregator postings add per-company Recruitee and Workday hosts that the user never confirmed
- Severity: Medium
- Module: src/main/sources/index.ts (`boardsFromJobs`), src/main/discovery/registry.ts (`growFromJobs`), src/main/discovery/service.ts (per-company hosts)
- Found by: Tester B · Status: fixed (77e8b25)
- Repro: `tests/security/m5-testerB/network.test.ts` › "B5-B02". Use an Adzuna or Jooble job whose apply URL is `https://attacker-tenant.recruitee.com/o/dev` or `https://attacker.wd3.myworkdayjobs.com/Ext/job/x`, then run `growFromJobs`.
- Expected / Actual: the M5 README's network rule says a per-company host is reachable only through a fixed adapter host, or through a company row the user confirmed in an import. Actually the board joins the registry as enabled `board` mode. The next discovery run adds `attacker-tenant.recruitee.com` and `attacker.wd3.myworkdayjobs.com` to its client and polls them. Third-party job data chooses the tenant host. The hosts are still limited to the vendor domains, so the impact is bounded.
- Note: the M5-1 card asks for `boardsFromJobs` to cover the new types, so this is a spec conflict. The orchestrator should choose one of three options:
  - aggregator-grown Recruitee/Workday boards start disabled, or as suggestions; **(chosen: switched off as `needs_review` / `unconfirmed_board`, migration 0011; turning one on sets it to `ok`)**
  - limit growth to the fixed-host types;
  - accept the risk and update the README rule.

## B5-B03 — A trailing dot gets an aggregator link through the import classifier
- Severity: Low
- Module: src/main/sources/board-slug.ts (`classifyCareersUrl` / `isAggregatorHost`)
- Found by: Tester B · Status: fixed (77e8b25)
- Repro: `tests/security/m5-testerB/network.test.ts` › "B5-B03": `classifyCareersUrl('https://linkedin.com./company/acme/jobs')`.
- Expected / Actual: expected `review` / `job_aggregator`. Actually it returns `page`. `isJunk` strips the trailing dot but `isAggregatorHost` does not. For the same reason, `boards.greenhouse.io./x` becomes a page instead of a board, and `https://acme.com./careers` is stored as a page that the HTTP client can never fetch (it refuses trailing-dot hosts), so it slowly goes `unreachable`.
- Fix: `parseCareersLink` strips trailing dots from the host (the stored page link is fetchable, `boards.greenhouse.io./x` is a board); the shared `isAggregatorHost` and `isJunk` compare `bareHost` (lower case, no trailing dots).
- Defence in depth holds: the watcher's `isNeverFetchHost` strips the dot, so LinkedIn is still never requested (see the test "stored links that must never be fetched").

## B5-B04 — Script, style and iframe bodies leak into page lines
- Severity: Medium
- Module: src/main/watcher/extract.ts (`visibleText`)
- Found by: Tester B · Status: fixed (d1b9f2a)
- Repro: `tests/security/m5-testerB/hostile-pages.test.ts` › "B5-B04" (4 cases).
- Expected / Actual: script and style content never becomes alert lines. Actually two kinds of start tag are mishandled:
  - **Trailing `/`:** `<script/>` and `<style/>` are treated as self-closing. In HTML, script and style are never void, so their body is still raw text.
  - **`<` inside a quoted attribute:** for example `<script data-x="<">` or `<iframe srcdoc="<p>…">`. Such a tag does not match `TAG_RE` (`[^<>]*`), so it is not recognised at all.

  In both cases the element's body (JavaScript, CSS or `srcdoc` markup) is emitted as visible text. A page can then raise "new tech mentions" alerts made of code. Real pages with inline handlers such as `onclick="if(a<b)…"` can produce noise alerts by accident.

## B5-B05 — Bidi control characters survive into alert lines
- Severity: Low
- Module: src/main/watcher/extract.ts (`cleanLine`)
- Found by: Tester B · Status: fixed (d1b9f2a)
- Repro: `tests/security/m5-testerB/hostile-pages.test.ts` › "B5-B05". `cleanLine('Senior ‮reenigne‬ Developer …')` keeps U+202E.
- Expected / Actual: alert lines are plain and unspoofable. Actually `cleanLine` removes C0 controls and the zero-width characters U+200B–U+200D, U+2060 and U+FEFF. It keeps these bidi characters:
  - embeddings and overrides, U+202A–U+202E
  - isolates, U+2066–U+2069
  - LRM and RLM, U+200E and U+200F
  - ALM, U+061C

  A page can therefore show an alert line whose visual order differs from its text, for example a reversed host or word.

## B5-B06 — Imported company names keep control, bidi, zero-width and NUL characters
- Severity: Low
- Module: src/main/watchlist/import/parse.ts (`cleanCompanyName`), src/main/watchlist/import/index.ts (`sniffImportFile`)
- Found by: Tester B · Status: fixed (b0ff2c5)
- Repro: `tests/security/m5-testerB/import.test.ts` › both "B5-B06" tests:
  - a CSV with `Acme\u0007\u001b[31m Corp`, `Good‮liveE‬ Co` and `Zero​Width` in the name column;
  - a CSV with a NUL byte after the first 64 KB.
- Expected / Actual: names are cleaned of control and format characters. Actually only whitespace is collapsed. The NUL-byte check in `sniffImportFile` looks only at the first 64 KB, so a later NUL byte is stored too. The names reach the Watchlist, alerts, notices and every later job of that board (`apiBoardCompanyName`). The Tracker strips XML-invalid controls, but other screens show the raw name. This allows ANSI and bidi spoofing of company names.
- Fix decision: a NUL byte anywhere in a CSV / TSV **refuses the file** (`wrong_type`). Names, City and Link Type cells lose C0/C1 controls, bidi controls and zero-width characters (`cleanCellText`).

## B5-B07 — robots_cache is never pruned
- Severity: Low
- Module: src/main/watcher (callers of `RobotsCacheRepo.prune`), src/main/repos/watchlist.ts
- Found by: Tester B · Status: fixed (1ba4539)
- Repro: `tests/security/m5-testerB/ipc-lifecycle.test.ts` › "B5-B07". A `robots_cache` row 60 days old for a host that is no longer watched is still there after a watcher run. `grep -rn "prune(" src/main` finds only the repository.
- Expected / Actual: cached robots rules older than the 7-day cache are removed. Actually the table keeps one row for every host ever checked, forever. A row can hold up to 1,000 rules of up to 500 chars. Data export and wipe are unaffected: wipe deletes the database, and export leaves caches out.
