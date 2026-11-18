# M3 — UI & integration

**Milestone work branch:** `m3-work` (rule 0: `git merge --ff-only m3-work`).
Read `docs/loop/WORKFLOW.md` (incl. *Commit policy*), `docs/loop/M2/REPORT.md`, every `docs/loop/M2/NOTES-*.md` (esp. `NOTES-wiring.md` for the IPC surface and startup order), then your card.

**M3 exit:** the user can run the full flow with `npm run dev` on their own data (cloud or local AI): import the master resume → review queue → prepare → **review and approve** the tailored resume / cover letter / answers → fill (or Gmail draft / open link) → submit → Applied in the app and in Tracker.xlsx. Covered end to end by renderer-driven e2e tests with mocks, plus a short manual checklist the user runs on their own data.

| Card | Wave | Depends on |
|---|---|---|
| [M3-0a Questions + tailoring carry-overs](M3-0a-questions-tailoring.md) | A | — |
| [M3-0b Main-side carry-overs + approval gate](M3-0b-main-carryover.md) | A | — |
| [M3-0c Review-screen data (citations, issue areas, prepare progress)](M3-0c-review-data.md) | A+ | M3-0b merged |
| [M3-1 UI foundation, review queue, applications list](M3-1-ui-foundation.md) | B | A merged |
| [M3-2 Application review screen](M3-2-application-review.md) | B | A merged |
| [M3-3 Content pool, import, profile](M3-3-content-profile.md) | C | M3-1 merged |
| [M3-4 Settings, keys & connections, AI usage, data](M3-4-settings.md) | C | M3-1 merged |
| [M3-5 Onboarding + end-to-end flows](M3-5-onboarding-e2e.md) | D | all above |

## Contract changes pre-approved for M3 (orchestrator)
Only these; anything else → stop and report.
- `applications.approve({ applicationId, revision })` → `{ ok: true, approvedRevision }` (M3-0b). `Application` gains `approvedRevision: number | null`.
- `jobs.list` filter and `JobReviewState` gain `closed` (B2-04, M3-0b).
- `app.notices()` → `{ id, kind: 'gmail_not_revoked' | 'tracker_numbers' | 'tracker_cloud_folder' | 'info', message, at }[]` and `app.dismissNotice({ id })` → `{ ok: true }` (B2-12 and similar startup messages, M3-0b).
- `applications.prepare` may return `questions` captured for the job; the `PreparedApplication` / draft gains `questions: { label, kind, required, options? }[]` (M3-0a).
- Any new DB column → `schema.ts` + generated migration `0005_m3_<card>_<short>` / `0006_…`, listed in the final report.

## Shared rules (all M3 cards)
- Same as M2: own folder per module, injected Electron APIs, no real network in tests, no secrets in repo, pin new deps exactly and justify, all three suites green, every e2e spec launches through `tests/e2e/net-guard.ts` (enforced), Touch ID stubbed in every spec that touches secrets/Gmail/wipe/cloud AI.
- **Renderer rules (SECURITY):** sandboxed, contextIsolation, strict CSP: no remote scripts/styles/fonts, no inline event handlers, no `eval`; the renderer talks to main only through `window.rozgar` (the typed preload bridge); secrets are write-only (show "configured ✓", never the value); external links only via `app.openExternal`. No new preload channels beyond the contracts.
- **Never click Submit/Apply, never send email.** The UI must make the human-in-the-loop explicit: "Fill" never implies "Submit".
- **User review is the grounding backstop:** fill / Gmail draft is refused (in main, not just the UI) unless the user approved the *current* draft revision (M3-0b gate, M3-2 UI).
- **UI quality:** accessible (keyboard, labels, focus, contrast), works at 1024×700 and up, light and dark. Builders of screens load the `frontend-design` skill before designing. Keep one small design system in `src/renderer/src/ui/` (M3-1 owns it; later cards reuse, not fork).
- Only M3-1 edits `src/renderer/src/App.tsx` routing/shell; later cards add screens under `src/renderer/src/screens/<name>/` and register them through the route table M3-1 provides.
- `src/main/index.ts`: only the wiring block of the module a card owns.
