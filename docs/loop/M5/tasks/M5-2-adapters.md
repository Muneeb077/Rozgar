# M5-2 — New board adapters: SmartRecruiters, Workable, Recruitee, Workday (builder card)

**Spec:** M5 README; M5-0's board-identity table in `company.ts`; the existing adapters `src/main/sources/{greenhouse,lever,ashby,board,core}.ts` (copy their shape: report, errors, validators, payload, normalize); SYSTEM_DESIGN §2/§3.1; SECURITY §4.9.

## Deliverables

### 1. Four adapters under `src/main/sources/`
Each one is a `ReportingJobSource` plus a `normalize*` function, registered in `NORMALIZERS`. The `// M5-2` stubs from M5-0 are replaced.

The endpoints below are the documented or widely used public ones. Implement against them, but confirm field names from the providers' public docs as you know them, and keep every parse **defensive**: zod schemas, unknown fields ignored, a bad posting skipped rather than failing the board.

| ATS | List | Detail (description) | Apply URL |
|---|---|---|---|
| SmartRecruiters | `GET https://api.smartrecruiters.com/v1/companies/{boardRef}/postings?limit=100&offset=N` | `GET …/postings/{id}` (`jobAd.sections.*.text`) | `https://jobs.smartrecruiters.com/{boardRef}/{id}` |
| Workable | `GET https://apply.workable.com/api/v1/widget/accounts/{slug}?details=true` (jobs with description) | — | posting `url` / `shortlink`, or `https://apply.workable.com/{slug}/j/{shortcode}/` |
| Recruitee | `GET https://{slug}.recruitee.com/api/offers/` (offers with `description`/`requirements` HTML) | — | `careers_url` / `careers_apply_url` |
| Workday | `POST https://{tenant}.wd{N}.myworkdayjobs.com/wday/cxs/{tenant}/{site}/jobs` with JSON `{appliedFacets:{}, limit:20, offset:N, searchText:""}` | `GET …/wday/cxs/{tenant}/{site}{externalPath}` (`jobPostingInfo.jobDescription`, `location`, `startDate`) | `https://{host}/{site}{externalPath}` (also the posting `url`) |

### 2. Volume and politeness
- **Paging:** stop at `total`, or after 1,000 postings per board (Workday: 50 pages of 20), whichever comes first.
- **Detail requests** (SmartRecruiters, Workday) are made **only for postings Rozgar has not stored yet**. Pass the known external ids in through the source context, the same way validators are passed. Cap them at 60 per board per run and 600 per run overall. The rest are fetched next run.
  - Before fetching details, apply the existing cheap pre-filters (Canada/remote-Canada location, French-title skip, title relevance) to the list data you already have. Find where the pipeline does this and reuse it, rather than fetching details for postings that will be dropped anyway.
  - Workday's list `locationsText` can say "2 Locations". Treat that as unknown and fetch the detail.
- **Rate:** per-host concurrency 1. Workday and Recruitee are effectively per-company hosts; keep at least 1 s between their requests. Global board concurrency follows the existing default. Handle `429`/`Retry-After` through the existing core.
- **A board that answers 404, or an empty-account error,** is archived exactly like today's boards (`ARCHIVED_BOARD_COOLDOWN_DAYS`).

### 3. Hosts
- Add `api.smartrecruiters.com` and `apply.workable.com` to `DEFAULT_ALLOWED_HOSTS`, and to the SYSTEM_DESIGN §5.2 list and the SECURITY §4.9 list.
- Recruitee and Workday hosts are **per company**. Build them **only** through M5-0's `boardApiHost(atsType, slug)` (strict patterns). Add them with `withAllowedHosts` for that discovery run only. Never add a wildcard.
- Add a security test: a slug that tries to escape still can't produce another host. Examples: `evil.com#`, `a.wd1.myworkdayjobs.com.evil`, uppercase, `..`, `%2e`.

### 4. Discovery wiring (`src/main/discovery/service.ts`)
- `BOARD_FACTORIES` and the board loop cover the new four. Boards come from the M5-0 repo query (enabled, board mode, not archived).
- Run reports and Settings → sources show the new sources the same way as the old ones.

### 5. Apply path
- Jobs from the new sources are **prepare-only**: resume, cover letter and link, exactly like today's Workday handling.
- Find how `atsType` routes in `src/main/apply/` and `applications/`, and make sure the new types take the prepare-only path and can never reach the Playwright fill path.
- Add tests proving it.

### 6. Opt-in live smoke script
`scripts/smoke/boards-m5.mjs` takes one real board per type from the command line and prints the counts. Agents **never run it**. The user runs it after hand-off. Document it in `docs/setup/` or the M5 checklist.

## Acceptance
- **Unit tests per adapter with synthetic fixtures in `tests/fixtures/m5-2/`.** Cover:
  - paging and `total`
  - details only for new ids, and the caps
  - bad, missing and huge fields
  - HTML description sanitising, using the existing normalize path
  - Canada location mapping
  - 404 → archive
  - 429 → retry-after
  - French posting flagged
- **Integration test:** discovery run with a mock `HttpClient` over all seven board types → jobs stored → second run: no duplicate jobs and no repeated detail calls.
- Security tests for hosts (§3) in `tests/security/m5-2/`.
- `npm run check` and `npm run test:security` green. Targeted e2e only (`--workers=1`), if you touch anything visible.

**Files owned:**
- `src/main/sources/{smartrecruiters,workable,recruitee,workday}.ts` (new)
- `src/main/sources/core.ts` and `board.ts` (generalising only; keep the old three green)
- `NORMALIZERS` and the exports in `src/main/sources/index.ts`, but **not** `boardsFromJobs` (M5-1)
- `src/main/net/allowlist.ts` (the two fixed hosts)
- `src/main/discovery/service.ts`
- the prepare-only routing in `src/main/apply/**` and `src/main/applications/**`. Don't touch the user's baseline applications changes except where routing strictly requires it.
- `scripts/smoke/boards-m5.mjs`
- the SYSTEM_DESIGN §5.2 and SECURITY §4.9 host lists
- `tests/{unit,integration,security}/m5-2/**`, `tests/fixtures/m5-2/**`

**Not yours:** `board-slug.ts` and `boardsFromJobs` (M5-1), contracts (frozen, so report instead), the renderer.
