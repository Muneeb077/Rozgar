# M2 — Features

**Milestone work branch:** `m2-work` (rule 0: `git merge --ff-only m2-work`).
Read `docs/loop/WORKFLOW.md` (incl. *Commit policy*), `docs/loop/M1/REPORT.md`, every `docs/loop/M1/NOTES-*.md`, then your card.

**M2 exit:** review queue → prepare (score, tailor, grounding check, render, ATS check, cover letter, answers) → fill (mock ATS form, stop before Submit) → user submits → `Applied` in DB + Tracker.xlsx — working end-to-end in tests with the mock LLM and local mock forms. Plus the API-key plumbing decided on 2026-11-11.

| Card | Wave | Depends on |
|---|---|---|
| [M2-0a Tracker carry-overs](M2-0a-tracker-carryover.md) | A | — |
| [M2-0b Core carry-overs](M2-0b-core-carryover.md) | A | — |
| [M2-1 Discovery](M2-1-discovery.md) | B | A merged |
| [M2-2 Tailoring](M2-2-tailoring.md) | B | A merged |
| [M2-3 Apply orchestrator](M2-3-apply.md) | C | B merged |
| [M2-4 Gmail, key tests, re-auth](M2-4-gmail-keys-reauth.md) | C | A merged |
| [M2-5 Application flow](M2-5-application-flow.md) | D | all above |

## Contract changes pre-approved for M2 (orchestrator)
Only these; anything else → stop and report.
- `settings.discovery.searches`: `{ label, keywords: string[], roleFamily, provinces: Province[], remoteCanadaOk: boolean }[]` (≤ 20) — saved searches for Adzuna/Jooble (M2-1).
- `secrets.test({ name })` → `{ ok: boolean, message: string, checkedAt }` — "Test connection" (M2-4). Gmail's test is part of `gmail.connect`/status.
- `gmail.status()` → `{ connected, email?, connectedAt?, scopes }` (M2-4).
- Internal (not IPC): a `ReauthGate` service; channels that change keys, connect/disconnect Gmail or wipe call it in main (M2-4).
- Any new DB columns needed by repositories must be added to `schema.ts` with a generated migration and listed in your final report (M2-1, M2-2, M2-5).

## Shared rules (all M2 cards)
- Same as M1: own folder per module, injected Electron APIs, no real network in tests (record public fixtures only), no secrets in repo, pin new deps exactly and justify, all three suites green, perf assertions through `tests/helpers/perf.ts`.
- **Do not edit `src/main/index.ts`** except M2-5 (final wiring). Expose `register<X>Handlers(handlers, deps)` / services from your folder.
- **Never click Submit/Apply, never send email.** M2-3 must enforce this with tests.
- Untrusted text (job descriptions, READMEs, portfolio pages) always goes to the LLM in `untrusted[]`, never in `system`/`trusted` (M1 Tester A note).
- Content store uses `INSERT … ON CONFLICT DO UPDATE`, never `INSERT OR REPLACE` (it cascades-deletes bullets).
- Packaged-app checks: spawn the binary with a temporary `--user-data-dir`; **never** launch via Finder/`open`; delete any `rozgar Safe Storage` keychain item your run creates.
