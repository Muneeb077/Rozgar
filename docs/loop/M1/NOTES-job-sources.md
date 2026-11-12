# M1-2 job sources — notes for M2 (from builder report)

**Seed slugs verified 2026-11-10:** Greenhouse `ada18` (Ada), `hootsuite`, `geotab` (`thinkific` 0 jobs). Lever `pointclickcare`, `fullscript`, `waveapps`, `d2l` (SF-only). Ashby `wealthsimple`, `cohere`, `1password`.
**404 — don't seed:** GH lightspeedhq, clio, wattpad, coveo, benevity, dapperlabs, wealthsimple, tophat, freshbooks, lightspeedcommerce; Lever koho, neofinancial, clearco, hopper, jobber, league, ecobee, nuvei, trulioo, ssense, kinaxis; Ashby faire, ritual.

**Report API:** factories return `ReportingJobSource` with `fetchWithReport(ctx)` → `SourceFetchReport { jobs, targets[{target, outcome ok|not_modified|failed|skipped, postings, requests, validators}], errors: SourceError[], requests, quotaRemaining, budgetExhausted, cancelled }`. `toDiscoveryErrors()` maps to contract `DiscoveryError`.
- `not_modified` (304): keep stored postings, persist `targets[].validators` per slug.
- Board 429 → rest of that source `skipped`; honour `retryAfterSeconds`. 404 → slug gone, archive/flag in registry.
- Adzuna/Jooble: pass `maxRequests` from quota counter (defaults 20/10); count `report.requests`.
- Lever/Ashby APIs don't give company names → pass `{ slug, companyName }` from the registry.
- Adapters don't retry/sleep — per-host rate limit/backoff belongs to the M1-1 HttpClient.
- `boardsFromJobs(jobs)` → registry growth from aggregator apply URLs. `dedupeJobs` prefers board over aggregator copy.
- `remote_ca` without province passes every province/city filter; jobs get first Canadian province only.
- Jobs may have both `applyUrl` and `applyEmail` (aggregators) — apply step decides.
- Job Bank real CSV headers unverified (flexible matching); board probing of employers is M2.
