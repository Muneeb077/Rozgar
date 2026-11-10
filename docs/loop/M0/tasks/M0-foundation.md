# M0 — Foundation (task card)

**Role:** builder · **Branch:** your worktree branch · **Read first:** `docs/loop/WORKFLOW.md`,
`docs/SYSTEM_DESIGN.md` §2, §4, §5.1, `docs/SECURITY.md` §4.4.

## Goal
A runnable, hardened Electron + Vite + React + TypeScript skeleton with the shared contracts, DB schema,
test tooling and npm scripts that every later milestone builds on. **No feature logic.**

## Files owned
Everything at repo root except `docs/` (you may only add `docs/loop/M0/NOTES.md`). Expected layout:
```
package.json, package-lock.json, tsconfig*.json, electron.vite.config.ts, electron-builder.yml,
eslint.config.js, vitest.config.ts, playwright.config.ts, .gitignore, .editorconfig, README.md
src/main/index.ts              hardened BrowserWindow, app lifecycle
src/main/ipc/router.ts         registers handlers from the channel map; validates with zod; checks sender
src/preload/index.ts           contextBridge exposes typed `window.rozgar` built from the channel map
src/renderer/                  React app: placeholder shell "Rozgar" with empty nav (Review, Applications, Content, Profile, Settings)
src/shared/contracts/          FROZEN after this task (see below)
src/main/db/schema.ts          Drizzle sqlite-core schema (types only — no driver wiring yet)
tests/unit/, tests/e2e/, tests/security/, tests/fixtures/   (with at least one real test each for unit + e2e)
scripts/smoke/README.md        "opt-in live checks go here"
```

## Stack (use current stable versions, pinned exactly)
electron, electron-vite, vite, react, react-dom, typescript, zod, drizzle-orm (+ drizzle-kit dev),
vitest, @playwright/test (Electron launch via `_electron`), eslint + typescript-eslint + eslint-plugin-react-hooks,
electron-builder. Nothing else unless essential (justify).

## Contracts (`src/shared/contracts/`) — design them carefully, they become frozen
- `job.ts` — `SourceId` (`greenhouse|lever|ashby|adzuna|jooble|jobbank`), `RoleFamily` (`tech|sales|admin|business_other`),
  `Level` (`intern|new_grad|junior|mid|senior|unknown`), `RawJob` (source-specific payload + source ids),
  `Job` (normalized; fields per SYSTEM_DESIGN §4 JOB table, plus `applyUrl`, `atsType`, `remote: 'remote_ca'|'hybrid'|'onsite'|'unknown'`),
  `JobFilter`, and `interface JobSource { id: SourceId; fetchJobs(ctx: SourceContext): Promise<RawJob[]>; normalize(raw: RawJob): Job | null }`
  with `SourceContext` = `{ http: HttpClient; signal: AbortSignal; now(): Date }` and a minimal `HttpClient` interface (`getJson`, `postJson`) so adapters are testable with fakes.
- `company.ts` — `AtsType` (`greenhouse|lever|ashby|workday|other`), `Company`.
- `content.ts` — `ContentSection` (`contact|summary|education|experience|project|skills|award`), `SourceRef` (`{ kind: 'tex'|'github'|'portfolio'|'textfile'|'manual'; ref: string }`), `ContentItem` (`id`, `parentId|null`, `section`, `text`, `fields` record for title/org/dates/location, `source: SourceRef`, `locked`).
- `tailoring.ts` — `TailoredBullet` (`text`, `sourceItemId`), `TailoredResume` (ordered sections of item ids + bullets), `GroundingIssue`, `AtsReport` (`passed`, `pageCount`, `checks: {name, passed, detail}[]`).
- `llm.ts` — `LlmTask` (`score|tailor|cover_letter|answer`), `interface LlmProvider { id: 'claude'|'ollama'|'mock'; complete<T>(req: { task: LlmTask; system: string; untrusted: string[]; trusted: string; schema: ZodType<T>; maxTokens: number }): Promise<{ data: T; usage: { inputTokens: number; outputTokens: number } }> }`.
- `application.ts` — `Channel` (`ats_form|email|prepare_only`), `ApplicationStatus` (`queued|prepared|filled|Applied|Interview|Rejected|Offer|Withdrawn|No response`), `Application`, `ScreeningAnswer` (`origin: 'profile'|'ai_draft'|'user'`), `Profile` (work auth, sponsorship, salary range, notice period, relocation, links, self-ID with default `prefer_not`).
- `ipc.ts` — a single `channels` object: for each channel in SYSTEM_DESIGN §5.1, a zod `input` and `output` schema. Export helper types. `secrets` channels have **no getter**. Include `app.ping` for tests.
- `index.ts` re-exports.

## Hardening required now (SECURITY §4.4)
`sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`; strict CSP for the
renderer (dev mode may allow the Vite dev server origin + HMR websocket only); deny `will-navigate` and all
`window.open`; deny all permission requests; open external `https:` links in the system browser only.
IPC router rejects messages from unexpected frames and invalid payloads (returns a typed error, never throws raw).
Fuses are **not** in scope (M1).

## npm scripts
`dev`, `build`, `typecheck`, `lint`, `test` (vitest run), `check` (= typecheck && lint && test),
`test:e2e` (builds then runs Playwright against the built app), `test:security` (vitest on `tests/security`, passes with no tests), `dist:mac` (electron-builder `--mac dmg`), `dist:win` (config only — do not run).

## Acceptance criteria
1. `npm ci && npm run check` passes from a clean clone.
2. `npm run test:e2e` launches the built app and asserts: window title "Rozgar"; the shell renders; `window.rozgar.app.ping()` returns `pong`; in the renderer `typeof require === 'undefined'` and `typeof process === 'undefined'`.
3. Unit tests: IPC router rejects an invalid payload and an unknown channel; every channel in §5.1 exists in `channels`; `secrets` has no read channel.
4. `src/main/db/schema.ts` defines all tables from SYSTEM_DESIGN §4 with the listed unique constraints/indexes; typechecks.
5. `.gitignore` covers `node_modules`, `out`, `dist`, `release`, `*.db`, `.env*`, `.DS_Store`, `test-results`, `playwright-report`.
6. README: one-paragraph description, prerequisites, the npm scripts.

## Out of scope
DB driver / encryption, secrets storage, fuses, any job source, LLM, LaTeX, UI beyond the placeholder shell.
