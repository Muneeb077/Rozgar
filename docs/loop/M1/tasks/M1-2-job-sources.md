# M1-2 — Job sources (builder card)

**Spec:** SYSTEM_DESIGN §2 "Discovery service" + "Normalize / dedupe / filter", §3.1, §7; requirements R1, R7.

## Goal
Pure, fixture-tested adapters for every job/company source, plus normalization, dedupe, language detection and filtering. No scheduler, no DB writes (M2).

## Files owned
`src/main/sources/**`, `src/main/pipeline/**` (normalize/dedupe/filter helpers), `tests/unit/sources/**`, `tests/fixtures/sources/**`, `package.json` (deps only).

## Deliverables
1. Factories implementing the frozen contracts, each taking its per-run inputs (slugs, saved searches, credentials passed in as plain values — never read secrets yourself):
   - `createGreenhouseSource({ slugs })` — `boards-api.greenhouse.io/v1/boards/{slug}/jobs?content=true`
   - `createLeverSource({ slugs })` — `api.lever.co/v0/postings/{slug}?mode=json`
   - `createAshbySource({ slugs })` — `api.ashbyhq.com/posting-api/job-board/{slug}`
   - `createAdzunaSource({ appId, appKey, searches })` — `api.adzuna.com/v1/api/jobs/ca/search/{page}`, pagination, quota-aware
   - `createJoobleSource({ apiKey, searches })` — POST `jooble.org/api/{key}`
   - `createJobBankCompanySource({ csvUrl })` (CompanySource) — parses the open.canada.ca monthly CSV into `CompanyCandidate`s; streaming/size-capped.
   - Slug discovery helper: given any apply URL, detect `greenhouse.io` / `lever.co` / `ashbyhq.com` boards → `{ atsType, slug }`.
2. `normalize()` for each: HTML → plain text (no scripts/iframes survive), Canadian location parsing (city, province code, `remote_ca|hybrid|onsite|unknown` — US-only/remote-US postings are dropped), level inference from title, role-family classification (tech / sales / admin / business_other) by keyword rules, `applyUrl`/`applyEmail`, `postedAt`.
3. Language detection (local, no AI) → `en|fr|unknown`; bilingual Canadian postings with an English section count as `en`.
4. Dedupe hash `(companyNameKey, normalized title, location)` + canonical URL helper.
5. `applyFilter(jobs, JobFilter)` honouring every contract field incl. `languages`.
6. Per-adapter error isolation: one bad slug/page never fails the whole fetch; errors returned in a structured way the scheduler (M2) can record.

## Fixtures
Record real responses **once** from the public, unauthenticated Greenhouse/Lever/Ashby board APIs for 2–3 Canadian employers each (trim to a few postings; no personal data). Adzuna/Jooble/Job Bank fixtures: build from their documented formats (don't call keyed APIs). Include hostile fixtures: script tags, huge descriptions, missing fields, French postings, US-only postings, duplicate cross-source postings.

## Acceptance criteria
- Every adapter tested with a fake `HttpClient` (from the contract) incl. 304/429/5xx/timeout handling and pagination.
- ≥ 30 location-parsing cases (e.g. "Toronto, ON", "Remote - Canada", "Vancouver, British Columbia", "Montréal (Hybrid)", "Remote, US" → dropped).
- French/English/bilingual detection cases; role-family and level cases.
- No network access in tests (a test asserts the fake is the only transport).
- All three suites green.
