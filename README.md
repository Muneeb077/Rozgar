# Rozgar

Rozgar is a desktop app for macOS and Windows that finds job postings across Canada, tailors a truthful,
ATS-safe resume and cover letter for each one from your own data, pre-fills the application form, and logs
it to a spreadsheet tracker. **A human always clicks Submit.** All personal data stays on your machine, and
secrets live in the OS keychain. It is built with Electron, TypeScript, React, zod and Drizzle (SQLite).
The design is in [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md) and [docs/SECURITY.md](docs/SECURITY.md).

> Status: **M4, hardening & packaging.** Discovery, review queue, tailoring, assisted apply, Gmail drafts,
> tracker and first-run setup all work; the macOS `.dmg` is ad-hoc signed and shipped with a checksum file.

## Install (macOS, from the `.dmg`)

Full steps: [docs/setup/INSTALL.md](docs/setup/INSTALL.md). In short:

1. Put `Rozgar-<version>-<arch>.dmg` and `SHA256SUMS` in one folder and check them:
   `shasum -a 256 -c --ignore-missing SHA256SUMS` (the `.dmg` must say `OK`).
2. Open the `.dmg` and drag **Rozgar** to **Applications**, then eject the disk.
3. The first time only: right-click **Rozgar** → **Open** → **Open** (it is signed ad hoc, not by an Apple
   Developer ID). Allow the keychain access ("Always Allow").
4. **Set up Rozgar** opens: follow [docs/setup/FIRST-RUN.md](docs/setup/FIRST-RUN.md).

To check a release with your own data, go through [docs/loop/M4/USER-CHECKLIST.md](docs/loop/M4/USER-CHECKLIST.md).

## Prerequisites

Rozgar does not include these. Install them before the first run:

| What | Why |
|---|---|
| A LaTeX engine: **MacTeX** or **BasicTeX** (gives `pdflatex`, preferred), MiKTeX on Windows, or **Tectonic** (`brew install tectonic`) | Builds the resume and cover-letter PDFs. Without one, Rozgar shows a notice and everything except PDFs works. |
| **Google Chrome** or **Microsoft Edge** | Rozgar fills application forms in its own window of one of them. |
| **Ollama** with a model (free, local) or an **Anthropic API key** | Scores jobs and writes drafts. |
| macOS 13+ (Ventura or newer, Apple silicon or Intel) or Windows 10/11 | |

For development you also need Node.js **22.12+** (tested on 23.11) and npm 11.

## Development

```sh
npm ci
npm run setup:electron   # downloads the Electron app (Electron 45 no longer does this during npm ci)
npm run dev        # the app with the Vite dev server (HMR for the renderer)
npm run check      # typecheck + lint + unit tests: must be green before any commit
```

`npm run dev` runs as a separate app, **rozgar-dev**: its data lives in `~/Library/Application Support/rozgar-dev` and its key in the keychain item "rozgar-dev Safe Storage", so it never touches an installed Rozgar's data or key. Packaged test runs (`release:install-test`, `release:flow-test`) refuse to start while an installed Rozgar's "rozgar Safe Storage" item exists; run them on a separate macOS user account (or set `ROZGAR_ALLOW_KEYCHAIN_RESET=1` if you accept losing access to that data).

| Script | What it does |
|---|---|
| `npm run setup:electron` | Downloads the Electron app into `node_modules/electron/dist` if it is missing (Electron 45 has no install script, so `npm ci` doesn't). Run after `npm ci`; `dev` runs it for you. |
| `npm run dev` | Runs the app with the Vite dev server (first runs `setup:electron`). |
| `npm run build` | Builds main, preload and renderer into `out/`. |
| `npm run typecheck` | Runs `tsc` over the main/preload/shared, renderer and test projects. |
| `npm run lint` | ESLint (typescript-eslint, type-aware, react-hooks), zero warnings. |
| `npm test` | Vitest unit, integration and security tests, once. |
| `npm run check` | `typecheck`, then `lint`, then `test`. |
| `npm run test:e2e` | Builds, then runs Playwright against the real Electron app. Every launch goes through the no-network guard (`tests/e2e/net-guard.ts`); sources, AI, Google and ATS forms are local mocks. |
| `npm run test:security` | The security suite: `tests/security` plus the at-rest/export/wipe integration tests in `tests/integration/m4-3`. |
| `npm run security:scan` | Builds, then runs Electronegativity over `src/` (the gate) and the built `out/`; any finding not in `security/electronegativity-allow.json` (each entry counted) fails. Offline. |
| `npm run security:audit` | `npm audit` (uses the network): fails on a moderate or higher advisory in a shipped package, including the Electron runtime; dev-only tooling is report-only. |
| `npm run db:generate` | Generates SQL migrations from `src/main/db/schema.ts` (drizzle-kit). |
| `npm run dist:mac` | Builds the ad-hoc-signed, fused macOS `.dmg` into `release/` and writes `release/SHA256SUMS`. |
| `npm run release:checksums` | Rewrites `release/SHA256SUMS` (`-- --verify` checks it). |
| `npm run release:flow-test` | Packaged flow test (after `npm run dist:mac`), see below. |
| `npm run release:install-test` | Installs from the `.dmg` into a temp dir and checks the installed (fused) copy: signature, fuses, trimmed package, start-up, quit on signals. `-- --all` adds every packaged spec. |
| `npm run dist:win` | Builds a Windows NSIS installer (run it on Windows). |

Packaged flow test (after `npm run dist:mac`): `npm run release:flow-test` (`scripts/release/make-test-build.mjs`) installs from the
`.dmg` into a temp dir and runs the discovery → prepare → approve → fill flow (mocks only, never submits)
on a test-only copy made from the same `app.asar`; see the header of `tests/e2e/m4-4-packaged-flow.spec.ts`.

Opt-in switches for e2e runs: `ROZGAR_DOC_SCREENS=1` rewrites the screenshots in `docs/loop/M3/screens/`;
`ROZGAR_E2E_STARTUP_STRESS=<rounds>` runs the start-up stress spec (`tests/e2e/m4-4-startup-stress.spec.ts`).

CI (GitHub Actions on macOS) runs the same checks as the npm scripts when you push.

## Layout

```
src/main/            Electron main process: services, IPC router, DB, LaTeX, apply orchestrator
src/preload/         Sandboxed preload: builds window.rozgar from the channel allowlist
src/renderer/        React UI (sandboxed, strict CSP)
src/shared/contracts Shared types + zod schemas (frozen; changes are approved per milestone)
build/               electron-builder hooks (fuses, ad-hoc hardened-runtime signing)
scripts/release/     dist, checksums, install test, packaged flow test
scripts/smoke/       Opt-in live checks (never run automatically)
tests/unit|integration|security|e2e|fixtures
docs/setup/          INSTALL, FIRST-RUN, GMAIL, SIGNING
```

Agent workflow rules are in [docs/loop/WORKFLOW.md](docs/loop/WORKFLOW.md).
