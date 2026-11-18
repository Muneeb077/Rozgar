# M3-0c — Data the review screen needs (builder card, added by orchestrator 2026-11-17)

Found by M3-2 while building the review screen's view models. Decisions below are the spec.

## Deliverables
1. **Citations reach the renderer.** `PreparedApplication` (and the stored draft) gain
   `letterSentences: { text, cites: string, citeLabel: string }[]` (the kept AI body sentences in order, with the cited pool entry/bullet id and a short human label such as "Lighthouse Data Systems · bullet 2"), and each `answers[i]` gains optional `sentences?: { text, cites, citeLabel }[]` for `ai_draft` answers. Store them with the draft (migration `0007_m3_0c_citations`). After a user `saveDraft` of the letter/answer, the stored citations for that part are cleared (the text is now the user's).
2. **Issues carry their area.** `groundingIssues[i]` gains `area: 'resume' | 'letter' | 'answers'`. A resume `saveDraft` replaces only `area: 'resume'` issues; letter and answer issues are kept.
3. **User edits are not re-checked (decision).** Text the user types is the user's own; `saveDraft` stores it without the grounding checker, as today. Update `docs/loop/M3/tasks/M3-2-application-review.md` deliverable 3 wording accordingly ("edits are saved as your own text; Rozgar doesn't re-check them").
4. **Prepare progress + cancel (pollable, no push events).** `applications.prepareStatus({ jobId })` → `{ running: boolean, step: 'score'|'tailor'|'ground'|'render'|'ats'|'letter'|'answers'|'questions'|null, startedAt: IsoDateTime | null }` and `applications.cancelPrepare({ jobId })` → `{ ok: true, cancelled: boolean }`. Cancel aborts via the existing prepare abort controller; nothing half-written is stored (existing crash-resume guarantees hold); the revision is unchanged.
5. **No PDF preview channel** in M3 (decision): the screen shows the plain-text resume view + ATS checks. Revisit in M4.

## Contract changes (approved by the orchestrator)
Exactly items 1, 2 and 4 above. Nothing else.

## Acceptance
- Integration tests through the IPC router for all four items; existing approval-gate, monotonic-status, busy-lock and soft-cap tests stay green.
- `prepareStatus` reports each step in order during a MockProvider prepare; cancel mid-tailor leaves no new revision, no orphan files.

**Files owned:** `src/main/applications/**`, `src/main/tailoring/service.ts` (returning citations/areas only), `src/shared/contracts/` (the approved fields/channels), `src/main/db/**` (migration), the applications wiring block of `src/main/index.ts`, `docs/loop/M3/tasks/M3-2-application-review.md` (item 3 wording), tests.
