# M0 — Foundation: milestone report

**Status:** exit criteria met — awaiting user approval to advance `main`.

## Loop history
| Round | Agents | Outcome |
|---|---|---|
| Build | 1 builder | Scaffold, contracts, schema, tooling — all 6 acceptance criteria met |
| Test 1 | Tester A (spec) ‖ Tester B (security) | 18 bugs + 2 orchestrator = 20 (0 Critical, 0 High, 9 Medium, 11 Low) |
| Fix 1 | Fixer 1 (contracts/schema) ‖ Fixer 2 (main/preload/router) | 20/20 fixed |
| Retest 1 | Retest A ‖ Retest B | 22/22 fixes verified, 0 reopened; 6 new (1 Medium, 5 Low) |
| Fix 2 | Fixer 1 ‖ Fixer 2 | 6/6 fixed + 2 hardening notes |

Round-2 fixes were small, test-first, and verified by the orchestrator's full-suite run; no third retest was run.

## Final state on `integration`
- `npm run check`: typecheck + lint clean, **1547 unit tests passed**
- `npm run test:security`: **1085 passed**
- `npm run test:e2e`: **46 passed**, 2 skipped (packaged-app specs; passed when run against a `--mac dir` build)
- Open bugs: **0**. Expected-fail tests: **0**.

## What M0 delivers
Hardened Electron 45 + React 19 + TS shell served from `app://rozgar`, sandboxed renderer, typed + zod-validated IPC (34 channels, write-only secrets, no renderer-supplied paths), gated external links, packaged-build DevTools lockdown, frozen contracts for M1–M4, Drizzle schema (with CHECKs, partial uniques, soft-deleted companies), test tooling.

## Known items carried forward
- `npm run dist:mac` fails in a path containing `&` (repo is under "N&U Projects") — M4 packaging will use a clean output dir.
- Allowlisted domains open without confirmation including subdomains — revisit in M2 with real apply URLs.
- Trusted Types CSP — M3 UI card.
- vitest 5 / eslint 10 print EBADENGINE warnings on Node 23 (harmless; Node 22/24 LTS avoids them).
