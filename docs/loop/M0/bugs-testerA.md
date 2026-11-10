# M0 — Tester A findings (functional + spec conformance)

Scope: the M0 task card's acceptance criteria, the frozen contracts in `src/shared/contracts/` checked
against SYSTEM_DESIGN §2–§5 / SECURITY and the M1–M4 features, `src/main/db/schema.ts` against §4, the
IPC router + preload, and scripts/config. B0-01 and B0-02 are not repeated here.

**Acceptance criteria: all 6 pass.** I checked them in this worktree and again in a fresh `git clone` in the
scratchpad: `npm ci` ✓, `npm run check` ✓, `npm run test:e2e` ✓ (9/9), `npm run test:security` ✓.
`.gitignore` and README match the card. I also packaged the app (`electron-builder --mac dir --arm64`,
output outside the `&` path) and booted it: title, ping, and every channel's typed error work from the
asar. The dev server (`electron-vite dev`) also boots: ping works and the dev CSP allows only
`localhost:5173` plus its websocket.

None of the bugs below breaks M0 itself. Most are **contract gaps that will force a change to the frozen
contracts** in M1–M4. Failing tests that reproduce them are marked `it.fails` and named after the bug id.

---

## B0-A01 — Email-application jobs cannot be represented (no recipient address; `applyUrl` is https-only)
- Severity: Medium
- Module: src/shared/contracts/job.ts
- Found by: tester-A · Status: fixed (9f7f05d)
- Repro: `tests/unit/testerA-contracts.test.ts` › "B0-A01 …" (2 `it.fails`). `JobSchema.parse({...job, applyUrl: 'mailto:jobs@acme.ca'})` throws (job.ts:62, `HttpsUrlSchema`). `Job` has no `applyEmail` field, and zod strips one if it is passed.
- Expected / Actual: SYSTEM_DESIGN §3.3 says a Gmail draft is created with "To from the posting", and `Channel` includes `email`. So a normalized `Job` (and `JobRecord`) must carry the recipient address, e.g. `applyEmail: z.email().nullable()`. / Nothing in `Job`, `JobRecord`, `Application` or `PreparedApplication` can hold it. Without it M4 cannot build the email flow unless the contract changes.

## B0-A02 — No IPC channel to save the user's edits to a prepared application before `fill`
- Severity: Medium
- Module: src/shared/contracts/ipc.ts, ipc-channels.ts
- Found by: tester-A · Status: fixed (9f7f05d)
- Repro: In the §3.2 sequence, `applications.prepare` returns the tailored resume, cover letter and answers, then "U->>UI: Edit / approve", then `applications.fill(jobId)`. `channels` (ipc.ts:79-94) has only prepare / fill / markApplied / list.
- Expected / Actual: a channel such as `applications.update({ id, resume?, coverLetter?, answers? })` (which re-renders, re-runs the ATS check and returns `PreparedApplication`), or edit fields on `fill`. Edits to AI-drafted answers are required by SECURITY §4.5 ("shown for review before use"). / No way to persist an edit: `fill` would use the unedited drafts. Contract change needed in M3/M4. Like B0-01, this is a gap in §5.1 itself.

## B0-A03 — No contracts or channels for the §6 observability screens and the SECURITY §4.5 AI request preview
- Severity: Medium
- Module: src/shared/contracts/ipc.ts
- Found by: tester-A · Status: fixed (9f7f05d)
- Repro: SYSTEM_DESIGN §6 requires a "Run history" screen (per source: fetched / new / errors / quota left) and an "AI usage" screen (tokens and estimated cost per day). SECURITY §4.5 requires "preview AI request". `channels` has no `discovery.history`, `ai.usage` or `ai.preview` channel. `DiscoveryStatusSchema` (ipc.ts:39-53) covers only the current or last run, with totals and no per-source counts or quota. Its `errors[].source` is `SourceIdSchema`, so failures outside a source (tracker read-back, scoring, LLM quota) cannot be reported.
- Expected / Actual: channel + schema for per-run, per-source history (with quota remaining), daily AI usage, and an AI request preview. Widen `errors[].source` (e.g. `SourceId | 'tracker' | 'scoring' | 'llm'`). / Missing, so adding these screens later changes the frozen IPC map.

## B0-A04 — `LlmResponse` does not report which model answered (or cache token usage)
- Severity: Low
- Module: src/shared/contracts/llm.ts:29-37
- Found by: tester-A · Status: fixed (9f7f05d)
- Repro: `JobMatch.model` (job.ts:99) and DB `match.model` are required. Cost accounting (§2 LLM gateway, §6 AI usage) depends on the model, since Haiku and Sonnet are priced differently and prompt caching is planned (§7). `LlmResponse` = `{ data, usage: { inputTokens, outputTokens } }` only.
- Expected / Actual: `LlmResponse` includes `model: string` and `usage.cacheReadInputTokens? / cacheCreationInputTokens?`. / The model choice is internal to each provider (`ClaudeProvider` picks Haiku or Sonnet per task, Ollama uses the configured model), so callers would have to duplicate that logic to fill `match.model` and compute cost.

## B0-A05 — `JobSource` cannot express Job Bank employer discovery (or registry growth in general)
- Severity: Medium
- Module: src/shared/contracts/job.ts:165-174
- Found by: tester-A · Status: fixed (9f7f05d)
- Repro: §2 says Job Bank is "employer discovery only": its CSV employers are probed for Greenhouse/Lever/Ashby boards. The only adapter interface is `fetchJobs(): RawJob[]` + `normalize(): Job | null`. `jobbank` is still a `SourceId`, a `JobFilter.sources` option and a `settings.discovery.sources` toggle.
- Expected / Actual: a way for a source to return company or board candidates (e.g. `discoverCompanies?(ctx): Promise<{ name; atsType; boardSlug }[]>`, or a separate `CompanySource` interface). / A Job Bank adapter would have to fake `RawJob`s whose `normalize` always returns null and pass employers out of band. The `jobbank` filter option is also meaningless because it never yields jobs.

## B0-A06 — Company registry does not deduplicate slug-less employers or slug case variants
- Severity: Low
- Module: src/main/db/schema.ts:48,55
- Found by: tester-A · Status: fixed (9f7f05d)
- Repro: `tests/unit/testerA-db-sqlite.test.ts` › "B0-A06 …" (2 `it.fails`). In SQLite, NULLs are distinct in a UNIQUE index, so `(ats_type='workday', board_slug=NULL, name='Acme Corp')` can be inserted any number of times. `('greenhouse','stripe')` and `('greenhouse','Stripe')` both insert, while the contract's `BoardSlugSchema` allows mixed case.
- Expected / Actual: one row per employer: a unique normalized-name key for slug-less companies, and a lower-cased (or `COLLATE NOCASE`) slug. / Every Adzuna/Jooble job for a Workday or other employer can create a new `company` row. The per-company cooldown (§2, joined through `job.company_id`) then fails to match, and the same board can be polled twice. The schema is not frozen and has no migrations yet, so it is cheap to fix now.

## B0-A07 — `company → job` cascades but `job → application` restricts, so deleting a company fails with a raw FK error
- Severity: Low
- Module: src/main/db/schema.ts:66,122
- Found by: tester-A · Status: fixed (9f7f05d)
- Repro: `tests/unit/testerA-db-sqlite.test.ts` › "B0-A07 …". Insert a company, a job and an application, then `DELETE FROM company` → `FOREIGN KEY constraint failed`. The same happens when pruning a closed posting that has an application.
- Expected / Actual: one consistent rule. Either jobs with applications are kept when a company is removed (application history is the dedupe source of truth, R5), so company → job should be `restrict` too or the company row is soft-deleted, or the cascade is intended and application → job is not `restrict`. / A cascade that can never succeed once the user has applied there.

## B0-A08 — `IpcError.issues` never reaches the renderer
- Severity: Low
- Module: src/shared/contracts/ipc-channels.ts:59-89, src/preload/index.ts:23
- Found by: tester-A · Status: fixed (f4389e4)
- Repro: `tests/unit/testerA-ipc-router.test.ts` › "B0-A08 …" (`it.fails`). The router returns `issues: [{path, message}]` for INVALID_INPUT. The preload throws `new Error(formatIpcErrorMessage(error))`, and that function serializes only `code` and `message`. `parseIpcError` therefore can never return `issues`.
- Expected / Actual: the renderer can get the field paths of a rejected `profile.set` / `settings.set`, e.g. as JSON after the code: `RozgarIpcError:<CODE>:<json>`. / They are dropped. The contract advertises a field that is unreachable, and fixing it later changes the frozen error format.

## B0-A09 — Renderer chooses the folder main writes `Tracker.xlsx` into (same class as B0-02)
- Severity: Medium
- Module: src/shared/contracts/settings.ts:63-68
- Found by: tester-A · Status: fixed (9f7f05d)
- Repro: `tests/unit/testerA-contracts.test.ts` › "B0-A09 …" (`it.fails`). `channels['settings.set'].input.parse({ tracker: { folder: '../../../Library/LaunchAgents' } })` succeeds. `folder` is any string up to 1000 characters. It need not be absolute or exist.
- Expected / Actual: as with B0-02, main picks the folder with a native dialog (e.g. a `tracker.chooseFolder()` channel) and `settings.set` cannot set `tracker.folder`. / A compromised renderer can make main write, and later read back, an xlsx file in any folder (SECURITY §3 least privilege).

## B0-A10 — `HttpsUrlSchema` accepts embedded credentials and loopback / private-network hosts
- Severity: Low
- Module: src/shared/contracts/common.ts:17-19 (used by `ingest.portfolio`, Profile links, Job URLs)
- Found by: tester-A · Status: fixed (9f7f05d)
- Repro: `tests/unit/testerA-contracts.test.ts` › "B0-A10 …" (2 `it.fails`). `https://user:pass@example.com`, `https://127.0.0.1:8443/`, `https://localhost/`, `https://192.168.0.1/` and `https://10.0.0.5/` are all accepted, for example as `ingest.portfolio({ url })`.
- Expected / Actual: renderer-supplied fetch targets (`ingest.portfolio`) reject userinfo and loopback, link-local and RFC 1918 hosts. Stored links reject userinfo. / Accepted. The renderer can point main's fetcher at local or LAN https services (the portfolio host is added to the allowlist dynamically, §5.2). The main-side HTTP client can still enforce this, so the impact is low.

## B0-A11 — `HttpClient` exposes only bodies: no status, headers, ETag/304 or Retry-After
- Severity: Low
- Module: src/shared/contracts/job.ts:140-157
- Found by: tester-A · Status: fixed (9f7f05d)
- Repro: §7 plans "ETag/If-Modified-Since where supported", per-host backoff on 429, and per-source "quota left" (§6). `getJson`/`postJson`/`getText` resolve to the body only, and `HttpRequestOptions` can send headers but no response metadata is returned.
- Expected / Actual: a response-metadata variant (e.g. `getJsonWithMeta(): { status, headers, body }`) or a result that signals not-modified. / Adapters cannot see 304 or quota headers, so these features must be hidden inside the client implementation (possible, but quota cannot reach the run history of B0-A03).

## B0-A12 — `JobFilter` cannot include or exclude French postings (R7)
- Severity: Low
- Module: src/shared/contracts/job.ts:111-128
- Found by: tester-A · Status: fixed (9f7f05d)
- Repro: `tests/unit/testerA-contracts.test.ts` › "B0-A12 …" (`it.fails`). `JobFilterSchema.safeParse({ langs: ['en'] })` is rejected (strict, no such key). `Job.lang` exists.
- Expected / Actual: R7 says French postings are "flagged/skipped", so the review queue and saved discovery filters need a `langs` filter (or an explicit `includeFrench` flag). / Not expressible. Adding it later changes the frozen filter schema.

---

## Notes (not bugs)
1. **DB enums are TypeScript-only.** `text(..., { enum })` emits no CHECK constraint, so SQLite accepts `source='monster'`, `role_family='astronaut'` (asserted in `testerA-db-sqlite.test.ts`). Fine if every write goes through Drizzle and zod; consider CHECKs for status and source.
2. **Local-only consistency.** `OllamaBaseUrlSchema` allows `localhost` and `[::1]`, but SECURITY §4.9 says "only `127.0.0.1`". `{ ai: { localOnly: true } }` with `providerByTask` all `claude` (the result of toggling local-only, since the patch fills defaults) is a valid `Settings`. The gateway must enforce local-only on its own. **Note (A) — Status: fixed (9f7f05d).**
3. **Patch semantics are "replace the whole section".** `settings.set({ ai: { localOnly: true } })` resets `providerByTask` and `ollama`. `profile.set({ contact: { email } })` blanks name and phone. This is documented, and asserted in the tests so a change is noticed, but the UI must always send full sections.
4. **Hard-coded caps** (`provinces.max(13)`, `statuses.max(9)` in job.ts:115 and ipc.ts:90) should use `PROVINCES.length` / `APPLICATION_STATUSES.length`. `.gitignore`'s `.env*` also ignores any future `.env.example`. `secrets.set` accepts whitespace-only values.
5. **Two sources of contact info** (`Profile.contact` and the content pool's `contact` section), and saved discovery filters reuse `JobFilter` including `limit`/`offset`/`reviewStates`. Worth deciding which one wins before M2/M3.

## Verified OK (no bug)
- Router: unknown and prototype channel names → UNKNOWN_CHANNEL. The sender check runs before input validation on every channel. Every channel without a handler → NOT_IMPLEMENTED (unit and e2e through the real bridge). Garbage payloads → INVALID_INPUT without calling the handler. INTERNAL and INVALID_OUTPUT never leak messages or values. Nested unknown output keys are stripped. Issues are capped at 20 and never echo values. Extra IPC arguments are rejected.
- Preload: frozen namespaces, functions cannot be replaced, extra JS arguments are dropped, and the rejection is a real `Error` that `parseIpcError` can parse.
- Renderer lockdown (e2e): `file://` navigation is blocked, iframes are blocked, inline scripts and inline handlers are blocked, eval is blocked for page scripts, notification and geolocation permissions are denied.
- Schema in real SQLite (node:sqlite + drizzle-kit DDL): the DDL applies. §4 uniques hold (job source+external_id, application job_id, company ats+slug), as do the single-running-run partial index, the score CHECK, content_item source NOT NULL, the bullet cascade, application → artifact/answer cascade, and ISO timestamp defaults.
- `ipc-channels.ts` and `ipc.ts` are consistent (enforced by `satisfies` and by unit tests).
