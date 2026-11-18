# M3-5 — Onboarding + end-to-end flows (builder card)

**Spec:** M3 exit in `README.md`; SYSTEM_DESIGN §3.

## Deliverables
1. **First-run onboarding** (shown until done, resumable): import master resume → profile basics (+ motivation text) → choose AI mode (local Ollama / Claude with key) → tracker folder → optional Adzuna / Gmail → first discovery run. Each step skippable where safe; links to the full screens.
2. **Renderer-driven e2e** of every SYSTEM_DESIGN §3 flow through the UI with fixtures, MockProvider, mock ATS forms, fake Google: discovery → queue → prepare → review → approve → fill → scripted submit → Applied + tracker row; email variant; prepare-only; tracker read-back (Interview appears in the list); "Did you submit?"; wipe.
3. **`npm run dev` readiness:** startup with an empty profile works; clear errors when pdflatex/Tectonic, Chrome/Edge, or Ollama are missing; `docs/setup/FIRST-RUN.md` (user-facing: install prerequisites, first run, privacy notes) and a short **manual checklist** for the user's own data (`docs/loop/M3/USER-CHECKLIST.md`).
4. Packaged check of the UI (temp `--user-data-dir`, never Finder/`open`, delete any `rozgar Safe Storage` keychain item before and after).

## Acceptance
- All flows above green 3 consecutive runs; no CSP violations; no network outside the guard.

**Files owned:** `src/renderer/src/screens/onboarding/**`, onboarding route registration, `tests/e2e/m3-5-*.spec.ts`, `docs/setup/FIRST-RUN.md`, `docs/loop/M3/USER-CHECKLIST.md`, tests.
