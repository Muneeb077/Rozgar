# M1 — Core modules

**Milestone work branch:** `m1-work` (rule 0: `git merge --ff-only m1-work`).
Read `docs/loop/WORKFLOW.md` (incl. *Commit policy*), `docs/loop/M0/REPORT.md`, `docs/loop/M0/NOTES.md`, then your card.

| Card | Pair | Depends on |
|---|---|---|
| [M1-1 Security core](M1-1-security-core.md) | 1 | — |
| [M1-2 Job sources](M1-2-job-sources.md) | 1 | contracts only (fake HttpClient) |
| [M1-3 Resume pipeline](M1-3-resume-pipeline.md) | 2 | contracts only |
| [M1-4 LLM gateway](M1-4-llm-gateway.md) | 2 | M1-1 HttpClient (merged before pair 2) |
| [M1-5 Tracker](M1-5-tracker.md) | 3 | contracts only |
| [M1-6 Ingestion](M1-6-ingestion.md) | 3 | M1-1 HttpClient |

## Rules shared by all M1 cards
- **Contracts are frozen.** Need a change → stop and report it.
- **Do not edit `src/main/index.ts`** except M1-1. Every module exposes a `register<Module>Handlers(router, deps)` function (or plain services) in its own folder; wiring into the app happens in M1-1 (DB/secrets/settings) or M3 (everything else).
- Each module lives in its own folder under `src/main/<module>/` with its tests in `tests/unit/<module>/` (and `tests/security/<module>/` where relevant). Fixtures go in `tests/fixtures/<module>/`.
- Pure logic must be unit-testable in Node without Electron; inject Electron APIs (`safeStorage`, `app.getPath`, `dialog`) through small interfaces.
- No real network in tests. You may *record* fixtures from **public, unauthenticated** endpoints once (trim them, strip anything personal); never call keyed APIs.
- New dependencies: pin exactly, justify in your final report.
- `npm run check`, `npm run test:security`, `npm run test:e2e` must be green before you finish.

## Notes from merged M1 modules (read before using them)
- **M1-1 security core:** `docs/loop/M1/NOTES-security-core.md`. Use `core.http` (exact-host allowlist; `http.withAllowedHosts([host])` for user hosts), `createLoopbackHttpClient` for Ollama, `core.secrets.getForUse(name)`, `core.log.child('module')`, test helpers in `tests/helpers/security-core.ts` and `tests/helpers/fake-transport.ts`; e2e launches pass `MOCK_KEYCHAIN` from `tests/e2e/launch-args.ts`.
- **M1-2 job sources:** `docs/loop/M1/NOTES-job-sources.md`.
- **Decision (orchestrator):** GitHub READMEs are fetched via `api.github.com/repos/{owner}/{repo}/readme` (base64) — no `raw.githubusercontent.com` needed.
