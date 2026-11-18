# M3-2 — Application review screen (builder card)

**Spec:** SYSTEM_DESIGN §3.2–3.3; `NOTES-tailoring.md`; `NOTES-apply.md`. Reuse M3-1's `ui/` and IPC client (wave B runs in parallel with M3-1: if M3-1's foundation isn't merged yet, build against its published interfaces in `src/renderer/src/ui/` from `m3-work` once available, coordinate via the orchestrator; do not fork the design system).

## Deliverables
`screens/application/` — opened from the review queue (Prepare) or the applications list.
1. **Prepare** with progress (score → tailor → ground → render → ATS → letter → answers) and cancel; errors explained.
2. **Resume diff:** master vs tailored per section/bullet (added, reworded, removed, reordered); each reworded bullet shows its source bullet; grounding issues (reverted rewrites, flagged missing skills) listed with plain-language reasons; ATS report (pass/fail per check); open the generated PDF (`app.openExternal` is not for files: add a read-only "Show PDF" using a main-provided preview channel only if pre-approved; otherwise "Reveal in Finder" is out of scope → show the ATS text extract instead).
3. **Cover letter:** framing (read-only, code-written) + body sentences each with its cited entry on hover/focus; dropped sentences listed with reasons; editable body (edits go through `saveDraft`; say plainly that edits are saved as your own text and Rozgar doesn't re-check them; after an edit the letter's citations are gone — M3-0c decision).
4. **Screening answers:** each question (from M3-0a) with its source (Profile / saved answer / AI cited / manual-blank), editable; sensitive questions clearly marked "from your Profile, never sent to AI".
5. **Approve gate:** an explicit "I reviewed this — approve" action per revision (`applications.approve`); Fill / Create Gmail draft buttons disabled until approved; any edit clears approval visibly.
6. **Act:** Fill (ATS form; copy states that Rozgar never clicks Submit), Create Gmail draft (email channel), Open posting (prepare-only); results (`browser_filled` detail, unmatched fields list, selector-health problems); then "Did you submit?" / Mark applied.
7. **AI transparency:** "Preview what will be sent" (`ai.previewRequest`) for tailor / letter / answers.

## Acceptance
- e2e (mock LLM, mock Greenhouse form): prepare → diff visible → edit letter → approval cleared → approve → fill → scripted submit → Applied shown; email variant creates one draft; fill refused before approval (UI and main).
- Accessible diff (not colour-only), keyboard operable.

**Files owned:** `src/renderer/src/screens/application/**`, its tests, `tests/e2e/m3-2-*.spec.ts`.
