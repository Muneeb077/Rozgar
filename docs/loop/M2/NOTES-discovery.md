# M2-1 discovery — notes for M2-2/M2-5 (from builder report)
- Wiring: `repos = createDiscoveryRepos(core.db.orm)`; `discovery = createDiscoveryService({ repos, settings, secrets, http, scoreJobs, log, appliedHistory?, jobBankCsvUrl? })`; `scheduler = createScheduler({ discovery, settings, powerMonitor, log })`; `scheduler.start()` / `stop()` on quit; `registerDiscoveryHandlers(handlers, { discovery, scheduler, jobs: repos.jobs })`.
- `scoreJobs(jobs: readonly JobRecord[], { signal }) => Promise<readonly JobMatch[]>` from M2-2: receives only unscored jobs, ≤ 200/run; discovery validates with `JobMatchSchema` and writes `match`. Throw → run error `scoring`, retried next run. Job text → `untrusted[]`.
- `appliedHistory` default `createDbAppliedHistory`; M2-5 may combine with tracker read-back.
- Migration `0001_m2_1_discovery.sql` exists — **the next migration must be `0002_*`**.
- Queue: ≥ `minMatchScore`, best first, ≤ `dailySoftCap` minus already queued since local midnight.
- Limits in `DEFAULT_DISCOVERY_LIMITS` (Adzuna 50/day, 20/run; Jooble 20/day, 10/run) — confirm real free-tier limits.
- Seed list: 11 verified boards in `src/main/discovery/seed-companies.json`.
