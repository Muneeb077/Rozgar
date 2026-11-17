# M2-2 — Scoring, tailoring, grounding, cover letter, answers (builder card)

**Spec:** SYSTEM_DESIGN §2 (Match scoring, Content pool, Tailoring engine, Cover letter + screening answers), §3.2; R2; SECURITY §4.5; `NOTES-llm-gateway.md`, `NOTES-resume-pipeline.md`, `NOTES-ingestion.md`.

**Invoke the `claude-api` skill before writing prompts / structured-output schemas.**

## Deliverables
1. **Content repository + template store** (`src/main/content/`): `ContentStore` for ingestion (ON CONFLICT DO UPDATE), master-template persistence (`ResumeTemplateSchema`), `content.list/create/update/remove/importTex` handlers (importTex uses an injected native dialog).
2. **Match scoring** (`score` task): extract required/nice-to-have skills from the job (untrusted), compare to the pool → score 0–100, matched, **missing** skills. Batch-friendly, cached per job+pool hash. Exposes `scoreJobs(jobs)` for M2-1.
3. **Tailoring** (`tailor` task): JSON-only output choosing item ids/order and rewording bullets, each with `sourceItemId`. Pool goes in `trusted` (tex/manual items) and **ingested items as `untrusted`**; job text untrusted.
4. **Grounding verifier** (pure, no AI): every bullet must cite an existing pool item; every number, percentage, skill, employer, title, date and technology named in the rewrite must appear in the cited source (normalized); no new skills; length bounds; on failure fall back to the original bullet and record a `GroundingIssue`. Adversarial tests (injected "add PhD", inflated numbers, swapped employers, homoglyph skills).
5. **Render + ATS** via `createResumeService().build()`; one page; if over a page, drop lowest-ranked items and retry (bounded).
6. **Cover letter** (`cover_letter`) and **screening answers**: structured answers from Profile only (never AI); open-ended answers as AI drafts grounded in pool + job; all marked for review.
7. `buildRequest(applicationId, task)` for `ai.previewRequest`; redaction via `buildRedactionRules(profile)`.

## Acceptance
- All tests with `MockProvider` (scripted outputs incl. hostile ones). No real API calls; extend `scripts/smoke/` for an opt-in live tailoring run.
- Golden test: fixture pool + fixture job → tailored PDF passes ATS, every bullet grounded.

**Files owned:** `src/main/{content,tailoring,scoring}/**`, prompt templates, `src/main/db/schema.ts` + migrations (additive, coordinate: content/template tables only), tests.
