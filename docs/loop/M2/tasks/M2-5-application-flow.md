# M2-5 — Application flow + main wiring (builder card)

**Spec:** SYSTEM_DESIGN §3.2–3.4; M2 exit criterion in `README.md`.

## Deliverables
1. **Application service** (`src/main/applications/`): `prepare(jobId)` (score → tailor → ground → render → ATS → cover letter → answers → store `PreparedApplication`), `saveDraft`, `get`, `list`, `fill` (M2-3), `markApplied` (DB status + `tracker.appendApplied` + `trackerRowId`), email channel → Gmail draft (M2-4), prepare-only channel. Idempotent, resumable after crash, one application per job.
2. **Tracker sync service:** read-back on each discovery run and app focus; apply statuses; retry pending appends (busy/numbers/corrupt).
3. **Profile handlers** `profile.get/set` (field encryption for sensitive fields via `core.fieldCipher`).
4. **Wire everything into `src/main/index.ts`:** discovery + scheduler, content/ingest, tailoring, LLM gateway (`registerLlmHandlers` with `buildRequest`), tracker (`settings.chooseTrackerFolder` + `ensureWorkbook`), applications, Gmail, key tests, reauth gate. Startup order and shutdown (stop scheduler, close browser, flush) documented.
5. **End-to-end test (the M2 exit):** fixture sources → discovery → queue → prepare with MockProvider → fill a mock Greenhouse form → scripted user submit → `Applied` in DB and a row in `Tracker.xlsx`. Plus email-channel and prepare-only variants.

**Files owned:** `src/main/{applications,profile,sync}/**`, `src/main/index.ts`, `tests/e2e/flow*.spec.ts`, `tests/integration/m2/**`.

## Added by orchestrator: B2-02 / B1-04
6. Move the tracker ExcelJS host from `worker_threads` to Electron **`utilityProcess`** (tests: `child_process.fork` with the same message protocol), with per-process memory limits and a timeout; the main process must survive any bomb that reaches the host. Verify it loads from the packaged asar (add `asarUnpack` if needed). You own `src/main/tracker/excel-host.ts` and the tracker worker entry for this item.
