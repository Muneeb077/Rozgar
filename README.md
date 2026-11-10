# Rozgar

Rozgar is a desktop app for macOS and Windows that finds job postings across Canada, tailors a truthful,
ATS-safe resume and cover letter for each one from your own data, pre-fills the application form, and logs
it to a spreadsheet tracker. A human always clicks Submit. All personal data stays on your machine, and
secrets live in the OS keychain. It is built with Electron, TypeScript, React, zod and Drizzle (SQLite).
The design is in [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md) and [docs/SECURITY.md](docs/SECURITY.md).

> Status: **M0 foundation**. This is a hardened app shell with shared contracts and the DB schema. No features yet.

## Prerequisites

- Node.js **22.12+** (tested on 23.11) and npm 11
- macOS (Apple Silicon or Intel) or Windows 10/11
- For later milestones: Google Chrome or Microsoft Edge (assisted apply), and a LaTeX engine (Tectonic or pdflatex)

```sh
npm ci
npm run dev
```

## npm scripts

| Script | What it does |
|---|---|
| `npm run dev` | Runs the app with the Vite dev server (HMR for the renderer). |
| `npm run build` | Builds main, preload and renderer into `out/`. |
| `npm run typecheck` | Runs `tsc` over the main/preload/shared, renderer and test projects. |
| `npm run lint` | Runs ESLint (typescript-eslint, type-aware, plus react-hooks) with zero warnings allowed. |
| `npm test` | Runs the Vitest unit and security tests once. |
| `npm run check` | Runs `typecheck`, then `lint`, then `test`. This must be green before any commit. |
| `npm run test:e2e` | Builds, then runs Playwright against the real built Electron app (local pages only). |
| `npm run test:security` | Runs only the security suite (`tests/security`). |
| `npm run db:generate` | Generates SQL migrations from `src/main/db/schema.ts` with drizzle-kit. |
| `npm run dist:mac` | Builds a macOS `.dmg` into `release/` with electron-builder (unsigned). |
| `npm run dist:win` | Builds a Windows NSIS installer. Configured only; run it on Windows or in CI. |

## Layout

```
src/main/            Electron main process: hardened window, IPC router, DB schema
src/preload/         Sandboxed preload: builds window.rozgar from the channel allowlist
src/renderer/        React UI (sandboxed, strict CSP)
src/shared/contracts Shared types + zod schemas (frozen after M0)
tests/unit|security|e2e|fixtures
scripts/smoke/       Opt-in live checks (never run automatically)
```

Agent workflow rules are in [docs/loop/WORKFLOW.md](docs/loop/WORKFLOW.md).
