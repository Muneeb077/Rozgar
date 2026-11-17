# M2-1 — Discovery: repositories, company registry, scheduler (builder card)

**Spec:** SYSTEM_DESIGN §2 (Scheduler, Discovery, Normalize), §3.1, §7; `NOTES-job-sources.md`; `NOTES-security-core.md`.

## Deliverables
1. **Repositories** (`src/main/repos/`): companies, jobs (with company join → `JobRecord`), discovery runs, per-board validators (ETag), quota counters. Synchronous Drizzle on `core.db.orm`, transactions for batch upserts.
2. **Company registry:** seed list (verified slugs in `NOTES-job-sources.md`; ship as a JSON resource), growth from `boardsFromJobs()`, Job Bank CSV employers probed for Greenhouse/Lever/Ashby boards (rate-limited, cached negative results), 404 → archive, name dedupe via `companyNameKey`.
3. **Discovery run:** for each enabled source build adapters (board slugs from registry, saved searches from `settings.discovery.searches`, keys via `secrets.getForUse`), run with `fetchWithReport`, persist validators, honour `retryAfterSeconds`/quota, normalize → dedupe (`dedupeJobs`) → filter (`settings.discovery.filters`, cooldown, already-applied) → upsert jobs → record `discovery_run` with per-source summary (`discovery.history`). One source failing never fails the run.
4. **Scheduler:** two daily times from settings, run lock (`discovery_run` partial unique index), catch-up on start/wake (`powerMonitor` injected), cancellation, no overlap; `discovery.runNow/status/history` and `jobs.list/skip` handlers.
5. Review queue size capped by `dailySoftCap`, ordered by match score (score comes from M2-2 via an injected `scoreJobs(jobs)`; use a stub in tests).

## Contract change (pre-approved)
`settings.discovery.searches` per `docs/loop/M2/tasks/README.md`.

## Acceptance
- Integration test: fixtures for all sources → run → DB contains deduped, filtered jobs; second run with 304s keeps postings; quota exhaustion recorded; history shows per-source counts.
- Scheduler tests with fake clock/powerMonitor (missed run, overlap, cancel).
- Perf: 3,000 boards × fixture responses processed < budget.

**Files owned:** `src/main/{repos,discovery,scheduler}/**`, `src/main/db/schema.ts` + migrations (additive only), `src/shared/contracts/settings.ts` (searches only), resources for the seed list, tests.
