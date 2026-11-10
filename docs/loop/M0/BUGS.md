# M0 — Bug ledger

## B0-01 — Content pool has no create/remove channels
- Severity: Medium
- Module: src/shared/contracts/ipc*.ts
- Found by: orchestrator (from builder report) · Status: fixed (9f7f05d)
- Repro: SYSTEM_DESIGN §5.1 lists only `content.list/update/importTex`; the Content editor needs to add and delete items.
- Expected / Actual: `content.create(item without id/source → source kind 'manual')` and `content.remove(id)` channels exist with zod schemas / they don't. **Contract change approved by orchestrator.**

## B0-02 — Renderer can pass file paths for imports
- Severity: Medium
- Module: src/shared/contracts/ipc*.ts
- Found by: orchestrator (from builder report) · Status: fixed (9f7f05d)
- Repro: `content.importTex` and `ingest.textFile` accept an optional `path` from the renderer.
- Expected / Actual: these channels take no path; main always opens a native file dialog (SECURITY §3 least privilege) / renderer-supplied path accepted. **Contract change approved by orchestrator.**

---
# Round 1 triage (orchestrator)
Full details for B0-Axx in `bugs-testerA.md` and B0-Bxx in `bugs-testerB.md`. All 20 bugs are **approved to fix now** (contracts are cheapest to change before the M0 freeze). Decisions where the fix wasn't obvious:

| Bug | Decision |
|---|---|
| B0-A01 | `Job.applyEmail?: string` (validated email); `applyUrl` stays https-only but becomes optional; zod refine: at least one of applyUrl/applyEmail. |
| B0-A02 | New channel `applications.saveDraft(applicationId, {resume edits, coverLetter, answers})`. |
| B0-A03 | New channels `discovery.history(limit)`, `ai.usage(range)`, `ai.previewRequest(applicationId, task)`; `DiscoveryStatus` errors carry `component: string` (any module), not only SourceId. |
| B0-A04 | `LlmResponse` adds `model: string` and `usage.cacheReadTokens?`, `usage.cacheWriteTokens?`. |
| B0-A05 | Separate `interface CompanySource { id; fetchCompanies(ctx): Promise<CompanyCandidate[]> }`; remove `jobbank` from `JobSource` ids and job filters (keep it as a CompanySource id). |
| B0-A06 | Company gets `nameKey` (normalized lower-case name) with a unique index; board slugs stored lower-case. |
| B0-A07 | company→job FK becomes `restrict`; Company gets `archivedAt` (soft delete). Never hard-delete companies with history. |
| B0-A08 | Preload error envelope carries `issues` (paths + messages only, capped at 20); `parseIpcError` recovers them. |
| B0-A09 / B0-02 | No renderer-supplied paths anywhere: `settings.tracker.folder` is read-only in settings.set; new `settings.chooseTrackerFolder()` opens a native dialog in main. Same pattern for `content.importTex()` / `ingest.textFile()` (no args). |
| B0-A10 | `HttpsUrlSchema` rejects credentials, `localhost`, loopback, private (RFC1918), link-local, CGNAT and `.local`/`.internal` hosts, IP literals except public. |
| B0-A11 | `HttpClient` methods return `{ status, headers, body }`; adapters read ETag / Retry-After / quota headers. |
| B0-A12 | `JobFilter.languages: ('en'\|'fr'\|'unknown')[]`, default `['en','unknown']`. |
| B0-B01 | External links only via an explicit `app.openExternal(url)` IPC channel; main rate-limits (≤3/min) and shows a native confirm dialog showing the full host unless the host is on the job/ATS allowlist. `setWindowOpenHandler` no longer opens anything. |
| B0-B02 | Packaged builds: `devTools: false`, application menu without View/Toggle DevTools. |
| B0-B03 / B0-B04 | Serve the renderer from a privileged custom scheme `app://rozgar/` via `protocol.handle` (only files under `out/renderer`, path-traversal safe). Sender check = exact origin `app://rozgar`. Removes file-path encoding issues. |
| B0-B05 | Unknown-key reporting capped (max 20 keys, each truncated to 64 chars). |
| B0-B06 | Router wraps output validation and `onInternalError` so nothing raw ever crosses IPC. |
| Note (A) | Ollama base URL must be `http://127.0.0.1:<port>`; `localOnly: true` + Claude provider is rejected by the settings schema. |

Not doing now: DB CHECK constraints (zod validates at the boundary), Trusted Types (goes into the M3 UI card), packaging drizzle-orm (fine).

## Fix assignment (round 1)
- **Fixer 1 — contracts & schema:** B0-01, B0-02, A01–A07, A09–A12, Note (A). Owns `src/shared/contracts/**` (except the error envelope / `parseIpcError`), `src/main/db/schema.ts`, related tests.
- **Fixer 2 — main/preload/router security:** B0-B01–B06, A08. Owns `src/main/index.ts`, `src/main/security.ts`, `src/main/ipc/router.ts`, `src/preload/**`, the error envelope + `parseIpcError`, `electron.vite.config.ts`, `src/renderer/index.html`, related tests. Adds the `app.openExternal` channel entry (coordinate: append only).

---
# Round 2 triage (orchestrator)
Retests verified **all 22 round-1 fixes** (none reopened). New: B0-RA01 (Medium), B0-RA02–RA05, B0-RB01 (Low) — details in `bugs-retestA.md` / `bugs-retestB.md`. All approved:

| Bug | Decision |
|---|---|
| B0-RA01 | New channel `applications.get(applicationId)` → `PreparedApplication`. DB `application` gains `tailored_resume` (json), `grounding_issues` (json), `missing_skills` (json), `cover_letter` (text). |
| B0-RA02 | `JobRecord.applyUrl/applyEmail` accept `null` (`.nullish()`), refine unchanged (at least one non-null). |
| B0-RA03 | `HttpsUrlSchema` also rejects single-label hosts, `.lan`, `.localdomain`, `ip6-localhost`/`ip6-loopback`, and bare `local`/`internal`/`home.arpa`. |
| B0-RA04 | `isPublicHostname` handles unbracketed IPv6 and every IPv4 shorthand (normalize via WHATWG URL host parsing, then classify). Must be safe for checking resolved IPs. |
| B0-RA05 | Name-key unique index becomes partial (`WHERE board_slug IS NULL`); add unique `(ats_type, board_slug)`; `companyNameKey` keeps combining marks (`\p{M}`). |
| B0-RB01 | `createExternalLinkOpener` also requires `isPublicHostname(url.hostname)`. |
| RetestB note 2 | Confirm dialog attaches to the sender's window (modal). |
| RetestB note 3 | `FAILED` messages capped at 500 chars. |

Not doing: narrowing allowlist subdomains (accepted design; revisit in M2 when real apply URLs are known), dev-port hijack (dev only), clock-backwards lockout (fails closed).

## Fix assignment (round 2)
- **Fixer 1 — contracts & schema:** RA01–RA05. Owns `src/shared/contracts/**` (except error envelope), `src/main/db/schema.ts`, related tests.
- **Fixer 2 — main:** RB01, notes 2–3. Owns `src/main/external-links.ts`, `src/main/index.ts`, `src/main/ipc/router.ts`, related tests. Imports `isPublicHostname` (Fixer 1 hardens it in parallel — don't edit it).
