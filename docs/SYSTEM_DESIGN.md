# Rozgar — System Design

> Status: **built through M4** (hardening & packaging). Decisions come from the design interview of
> 2026-11-10 and the milestone reviews; the M4 decisions (2026-11-17) are in §6 "Packaging & release" and §8.
> Security details live in [SECURITY.md](SECURITY.md); this doc summarizes them in §6.

## 1. Overview

Rozgar is a desktop app (macOS + Windows) that finds job postings across Canada, tailors a truthful,
ATS-safe resume and cover letter for each one from the user's own data, pre-fills the application,
and logs it to a spreadsheet tracker. **A human always clicks Submit.**

**Users:** 2–3 people, each running their own copy on their own computer. No server, no shared account.

### Key requirements

| # | Requirement | Target |
|---|---|---|
| R1 | Discover tech + business (sales, admin) roles, all Canada + remote-Canada, filterable by level and city | Background search **2×/day** |
| R2 | Tailor resume from a structured content pool (LaTeX resume, GitHub, portfolio, text file) — **never invent facts** | 100% of bullets traceable to a source item |
| R3 | Output is ATS-safe | Compiles clean, 1 page, text extraction passes on every PDF |
| R4 | Assisted apply: pre-fill Greenhouse / Lever / Ashby forms; Gmail **drafts** for email jobs; Workday / LinkedIn / Indeed = prepare-only | User approves every submission; soft cap **15–25 apps/day** |
| R5 | Log each application to an `.xlsx` tracker (link, description, company, position, status dropdown) and read status updates back | No duplicate applications |
| R6 | All personal data stays on the user's machine; secrets in the OS keychain | Zero app-owned cloud storage |
| R7 | English only in v1; French postings detected and flagged/skipped | — |
| R8 | Swappable AI: local (Ollama) or hosted (Claude API) | Switch per task in Settings |

### Non-goals (v1)
Auto-submitting without the user; multi-user sync; logging into LinkedIn/Indeed/Workday; French resumes; a hosted web version.

## 2. Architecture

Rozgar is an **Electron + TypeScript** app. The React UI (renderer) is sandboxed and can only reach the
privileged **main process** through a small, typed IPC bridge. All network access, file access, secrets,
browser automation and AI calls happen in the main process or in child processes it controls.

```mermaid
flowchart LR
  subgraph Client["User's computer (Mac / Windows)"]
    UI["Renderer: React UI<br/>review queue · profile · settings"]
    Main["Main process<br/>IPC router · scheduler · services"]
    DB[("SQLite (SQLCipher)<br/>jobs · content · applications")]
    KC[["OS keychain<br/>DB key · API keys · OAuth tokens"]]
    FS["App files<br/>PDFs · LaTeX template · logs"]
    XLSX["Tracker.xlsx<br/>(user-visible folder)"]
    TeX["LaTeX compiler (user's install)<br/>pdflatex / Tectonic (sandboxed)"]
    PW["Playwright browser<br/>(visible, isolated profile)"]
    OL["Ollama (localhost)"]
  end
  subgraph External["Internet"]
    JOBS["Job sources<br/>Greenhouse · Lever · Ashby<br/>Adzuna · Jooble · Job Bank CSV"]
    LLM["Claude API"]
    GM["Gmail API (drafts)"]
    GH["GitHub API · portfolio site"]
    ATS["Company application forms"]
  end
  UI <-->|typed IPC| Main
  Main --> DB
  Main --> KC
  Main --> FS
  Main <--> XLSX
  Main --> TeX
  Main --> PW
  Main --> OL
  Main -->|HTTPS| JOBS
  Main -->|HTTPS, redacted| LLM
  Main -->|OAuth| GM
  Main -->|HTTPS| GH
  PW -->|user clicks Submit| ATS
```

Inside the main process, services are layered so the AI can only *produce content* — it never triggers actions:

```mermaid
flowchart TB
  SCH["Scheduler<br/>2×/day + on demand"] --> DISC
  subgraph Pipeline
    DISC["Discovery<br/>source adapters + company registry"] --> NORM["Normalize · dedupe ·<br/>language detect · filter"]
    NORM --> MATCH["Match scoring"]
    MATCH --> Q["Review queue"]
  end
  Q -->|user approves| TAIL["Tailoring engine<br/>select · rewrite · ground-check"]
  TAIL --> REND["LaTeX renderer + ATS checker"]
  TAIL --> CL["Cover letter + screening answers"]
  REND --> APPLY["Apply orchestrator"]
  CL --> APPLY
  APPLY --> TRK["Tracker sync"]
  LLMG["LLM gateway<br/>redaction · schema validation"]
  MATCH -.-> LLMG
  TAIL -.-> LLMG
  CL -.-> LLMG
```

### Components

**Renderer (React UI).** Screens: Review Queue (job, match score, missing-skill flags, diff of tailored vs.
master resume, Approve / Edit / Skip), Applications, Content Pool editor, Profile (screening answers),
Settings (sources, filters, AI provider, Gmail, tracker location). Runs with `sandbox: true`,
`contextIsolation: true`, `nodeIntegration: false` and a strict CSP. It holds no secrets.

**Preload bridge + IPC router.** Exposes a fixed list of functions (`window.rozgar.jobs.list()` etc.) via
`contextBridge`. Every message is validated against a **zod** schema in the main process before use.

**Scheduler.** Runs discovery at two user-set times per day while the app is running in the tray; launches
at login (opt-in). Uses a lock row in SQLite so two runs never overlap. Missed runs execute on next start.

**Discovery service.** One adapter per source behind a common `JobSource` interface:

| Adapter | Endpoint | Auth | Role |
|---|---|---|---|
| Greenhouse | `boards-api.greenhouse.io/v1/boards/{slug}/jobs?content=true` | none | main tech feed |
| Lever | `api.lever.co/v0/postings/{slug}?mode=json` | none | main tech feed |
| Ashby | `api.ashbyhq.com/posting-api/job-board/{slug}` | none | main tech feed |
| Adzuna | `api.adzuna.com/v1/api/jobs/ca/search/{page}` | app_id + app_key | business roles + breadth |
| Jooble | `jooble.org/api/{key}` (POST) | key | optional backup |
| Job Bank | monthly CSV from open.canada.ca | none | employer discovery only |

The **company registry** grows automatically from: (1) Adzuna/Jooble results whose apply URL points at
`greenhouse.io` / `lever.co` / `ashbyhq.com` → slug extracted and added; (2) a bundled seed list of Canadian
employers; (3) Job Bank CSV employers probed for those three boards. Google Custom Search is **not used**
(closed to new customers; shutting down 2027-01-01). Each adapter has its own rate limiter, retry with
backoff, and quota counter (Adzuna/Jooble limits must be confirmed on their developer portals).

**Normalize / dedupe / filter.** Maps every source to one `Job` shape; dedupes by
`(company, normalized title, location)` hash plus canonical URL; detects French with a local
language-ID library (no AI call); applies user filters (role family, level, city/province, remote-Canada);
drops jobs already applied to or applied to at the same company within a cooldown window.

**Match scoring.** Cheap model (Claude Haiku 5.5 or local) extracts required skills from the description
and scores against the content pool. Output: score 0–100, matched skills, **missing skills** (shown, never
added). Only jobs above a threshold enter the review queue; the queue is capped to the daily soft limit.

**Content pool.** The master resume `.tex` is converted **once** into structured content (`content` tables:
contact, summary, education, experience → bullets, projects → bullets, skills). GitHub (public repos:
README, languages, topics), the portfolio URL and the text file add *supplementary* items. Every item has a
stable ID and a `source` reference. The user can edit and lock items in the UI.

**Tailoring engine.** Given a job + content pool, the model returns **JSON only**: chosen item IDs, order,
and reworded text per bullet, each tagged with the source item ID it came from. The **grounding verifier**
then rejects any bullet without a valid source ID, any number/skill/title/date not present in its source,
and any skill not in the pool. Rejected bullets fall back to the original wording.

**LaTeX renderer + compiler.** The user's layout becomes a template with named slots; content is inserted
with full LaTeX escaping (`& % $ # _ { } ~ ^ \`). Compiled in a temp dir by the **user's own TeX install**:
`pdflatex` (MacTeX / BasicTeX / TeX Live / MiKTeX) first, else a Tectonic the user installed (`brew install
tectonic`). **Rozgar ships no TeX engine** (M4 decision): without one, a readiness notice says what to install,
and everything except building PDFs still works. Shell-escape disabled, a timeout, and no network. A
layout-locked template means tech and business versions look identical.

**ATS checker.** Extracts text from the PDF with pdf.js and asserts: 1 page; contact line parses (email,
phone, city); section headings present in order; no private-use/icon glyphs; no hyphen-split keywords;
every selected skill appears verbatim. Failing PDFs are blocked from use.

**Cover letter + screening answers.** Structured fields (work authorization, sponsorship, salary range,
notice period, relocation, links, voluntary self-ID) come straight from the Profile — never from the AI.
Open-ended questions ("Why us?") get AI drafts from the job + content pool, shown for review.

**Apply orchestrator.** Per-ATS form fillers for Greenhouse, Lever and Ashby drive a **visible** Playwright
browser (system Chrome/Edge, separate Rozgar profile). It fills fields, uploads the generated PDF, and
**stops**. The user reviews and clicks Submit. The orchestrator detects the confirmation page, then marks
the application `Applied`. Email jobs → a Gmail draft with the PDF attached. Workday/LinkedIn/Indeed →
"prepare-only" card with files and the job link.

**Tracker sync.** ExcelJS writes `Tracker.xlsx` (columns: Date, Company, Position, Job Link, Job Description,
Status, Rozgar ID) with a data-validation dropdown on Status. On each run, Rozgar reads Status back by
`Rozgar ID`. SQLite remains the source of truth for dedupe; the spreadsheet is the user's view.

**LLM gateway.** One `LlmProvider` interface with `ClaudeProvider` (Haiku 5.5 for scoring, Sonnet 5.5 for
writing) and `OllamaProvider` (7–8B model on `127.0.0.1`). Responsibilities: PII redaction before
sending, prompt templates that fence untrusted job text, JSON-schema output validation, token/cost
accounting, and a per-user "local only" switch.

**Ingestion.** GitHub REST (public, unauthenticated or with an optional fine-grained read-only token),
portfolio fetch (HTML → text, same-origin pages only, size-capped), and text-file import.

**Data stores.**
- **SQLite** via `better-sqlite3-multiple-ciphers` (SQLCipher-compatible encryption), schema managed by Drizzle migrations.
- **OS keychain** via Electron `safeStorage` (macOS Keychain / Windows DPAPI): DB key, API keys, OAuth tokens.
- **App files** in the per-user app-data directory: template, generated PDFs, rotated redacted logs.
- **Tracker.xlsx** in a user-chosen folder (plaintext by design — see SECURITY.md §4.3).

## 3. Request flows

### 3.1 Scheduled discovery (twice a day)
0. Gate: no scheduled or catch-up run until the first-run setup is finished (the master resume is imported
   and the user clicked **Finish setup**; for profiles set up before M4, a first search counts). Manual
   "Find jobs now" runs always work.
1. Scheduler acquires the run lock; checks network.
2. For every company in the registry, the matching board adapter fetches open jobs (concurrency ≈ 5, per-host rate limit).
3. Adzuna (and Jooble if enabled) are queried with saved searches (role family × province); new board slugs found in apply URLs are added to the registry.
4. Results are normalized, deduped, language-checked, and filtered.
5. Tracker statuses are read back; jobs at companies/roles already applied to are dropped.
6. Match scoring runs on new jobs; the top N (≤ daily soft cap) enter the review queue.
7. A desktop notification: "12 new matches ready to review".

### 3.2 Assisted apply (most important path)

```mermaid
sequenceDiagram
  actor U as User
  participant UI as Renderer
  participant M as Main process
  participant L as LLM gateway
  participant T as LaTeX + ATS check
  participant B as Playwright browser
  participant X as Tracker.xlsx
  U->>UI: Open job in review queue, click "Prepare"
  UI->>M: ipc applications.prepare(jobId)
  M->>L: tailor(job text, content pool) — PII removed
  L-->>M: JSON {items, rewrites, sourceIds}
  M->>M: Grounding verifier (reject unsupported claims)
  M->>T: Render template + compile
  T-->>M: resume.pdf + ATS report (pass)
  M->>L: cover letter + open-ended answers
  L-->>M: drafts
  M-->>UI: Diff view, ATS report, drafts
  U->>UI: Edit / approve
  UI->>M: ipc applications.fill(jobId)
  M->>B: Open apply URL, fill fields, upload PDF
  Note over B: Orchestrator stops here — never clicks Submit
  U->>B: Review form, solve CAPTCHA if any, click Submit
  B-->>M: Confirmation page detected
  M->>M: applications.status = Applied
  M->>X: Append row (Status = Applied)
  M-->>UI: Done
```

If the confirmation page isn't detected (closed tab, unusual flow), the UI asks "Did you submit?" and the
user marks it manually.

### 3.3 Email application
Steps 1–8 of 3.2, then the main process creates a **Gmail draft** (To from the posting, subject, cover letter
body, PDF attachment). The user sends it from Gmail; Rozgar marks the application `Applied` after the user
confirms in the UI.

### 3.4 Tracker read-back
On every discovery run and on app focus, Rozgar opens `Tracker.xlsx` read-only, maps rows by `Rozgar ID`,
and updates local statuses (Interview, Rejected, …). Unknown rows are ignored; a locked or missing file is
skipped with a warning. If the user re-saved it as `.numbers`, the UI explains how to export back to `.xlsx`.

## 4. Data model

```mermaid
erDiagram
  COMPANY ||--o{ JOB : posts
  JOB ||--o| MATCH : "scored as"
  JOB ||--o| APPLICATION : "applied via"
  APPLICATION ||--o{ ARTIFACT : produces
  APPLICATION ||--o{ ANSWER : includes
  CONTENT_ITEM ||--o{ CONTENT_ITEM : "bullets of"
  PROFILE ||--o{ ANSWER : "prefills"

  COMPANY {
    int id PK
    text name
    text ats_type
    text board_slug
    text discovered_via
    datetime last_polled
  }
  JOB {
    int id PK
    int company_id FK
    text source
    text external_id
    text url
    text title
    text location
    text level
    text role_family
    text lang
    text description
    text dedupe_hash
    datetime posted_at
  }
  MATCH {
    int job_id PK
    int score
    json matched_skills
    json missing_skills
    text model
  }
  APPLICATION {
    int id PK
    int job_id FK
    text channel
    text status
    datetime prepared_at
    datetime applied_at
    text tracker_row_id
  }
  ARTIFACT {
    int id PK
    int application_id FK
    text kind
    text path
    text sha256
    json ats_report
  }
  ANSWER {
    int id PK
    int application_id FK
    text question
    text answer
    text origin
  }
  CONTENT_ITEM {
    text id PK
    text parent_id FK
    text section
    text text
    text source
    bool locked
  }
  PROFILE {
    int id PK
    text field
    blob value_encrypted
  }
```

**Key constraints and indexes**
- `JOB(source, external_id)` unique, and `JOB(dedupe_hash)` index — cross-source dedupe.
- `APPLICATION(job_id)` unique — one application per job; index on `(company_id, applied_at)` via join for the cooldown rule.
- `COMPANY(ats_type, board_slug)` unique — registry never double-polls a board.
- `PROFILE.value_encrypted` — sensitive answers (e.g. self-ID, salary) get a second layer of field encryption on top of the encrypted DB.
- `CONTENT_ITEM.source` — required; the grounding verifier depends on it.

## 5. API surface

### 5.1 IPC (renderer → main). All calls validated with zod; no generic "run" or "fetch" channel exists.

| Channel | Purpose |
|---|---|
| `jobs.list(filter)` / `jobs.skip(id)` | Review queue |
| `discovery.runNow()` / `discovery.status()` / `discovery.history(limit)` | Manual run, progress, run history |
| `applications.prepare(jobId)` | Tailor resume + cover letter + answers |
| `applications.get(applicationId)` | Re-open a stored draft (no re-tailoring) |
| `applications.saveDraft(applicationId, edits)` | Save user edits before filling |
| `applications.fill(jobId)` | Open browser and pre-fill |
| `applications.markApplied(id)` / `applications.list()` | Status + history |
| `content.list()` / `content.create(item)` / `content.update(patch)` / `content.remove(id)` | Content pool |
| `content.importTex()` | Import master resume (main opens a native file dialog; no renderer paths) |
| `ingest.github(user)` / `ingest.portfolio(url)` / `ingest.textFile()` | Supplementary data (text file via native dialog) |
| `profile.get()` / `profile.set(fields)` | Screening answers |
| `settings.get()` / `settings.set(...)` | Sources, filters, AI provider (secrets reported as configured yes/no only) |
| `settings.chooseTrackerFolder()` | Native folder dialog for Tracker.xlsx |
| `ai.usage(range)` / `ai.previewRequest(applicationId, task)` | AI cost screen, "preview what will be sent" |
| `app.openExternal(url)` | Open a link in the system browser (rate-limited, confirm for unknown hosts) |
| `app.ping()` | Health check (tests) |
| `secrets.set(name, value)` / `secrets.clear(name)` | Write-only: renderer can set, never read back |
| `gmail.connect()` / `gmail.disconnect()` | OAuth flow / revoke |
| `data.export()` / `data.wipe()` | Portability and full erase |

### 5.2 Outbound (main → internet)
Host allowlist: `boards-api.greenhouse.io`, `api.lever.co`, `api.ashbyhq.com`, `api.adzuna.com`,
`jooble.org`, `open.canada.ca`, `api.anthropic.com`, `gmail.googleapis.com`, `oauth2.googleapis.com`,
`accounts.google.com`, `api.github.com`, the user's portfolio host. The Playwright browser is separate and
may visit company application domains (see SECURITY.md §4.6).

## 6. Cross-cutting concerns

**Security & privacy (summary — full detail in [SECURITY.md](SECURITY.md)).**
- Encrypted SQLite; key held in the OS keychain via `safeStorage`.
- API keys and OAuth tokens only in the keychain; renderer can never read them.
- Hardened Electron: sandbox, context isolation, CSP, typed + validated IPC, navigation lockdown, fuses.
- AI calls are redacted (no phone, email, address, salary, self-ID); "local only" mode never leaves the machine.
- Job descriptions are treated as untrusted (prompt-injection fencing, JSON-only output, grounding verifier).
- LaTeX compiled with shell-escape off, paranoid file access, temp dir, timeout.
- Browser automation in an isolated profile; code path to click Submit does not exist. Rozgar takes no
  screenshots of the forms or pages it fills (M4 decision).
- Gmail limited to the compose scope, used only to create drafts; tokens revocable from the UI.
- One-click export and wipe; PII-redacted logs; no telemetry.

**Background jobs.** In-process scheduler with SQLite lock; heavy work (LaTeX, PDF parse) in child
processes so the UI never freezes.

**Data retention.** Generated artifacts (tailored `.tex`, resume and cover-letter PDFs) older than
`settings.data.artifactRetentionDays` (default **90 days**, 7–3650) are deleted at start and daily; the
application rows and the tracker stay. Export and wipe are in Settings.

**Packaging & release (M4).**
- macOS: `npm run dist:mac` builds a `.dmg` (electron-builder) whose app is fused (no run-as-node, no
  `NODE_OPTIONS`, no `--inspect`, asar-only with integrity check, cookie encryption) and signed **ad hoc**
  with the hardened runtime — there is no Apple Developer ID. `release/SHA256SUMS` is published with it;
  the user checks it (`shasum -a 256 -c SHA256SUMS`) and opens the app the first time with right-click →
  Open. A Developer ID + notarization path is documented and wired (env-driven) but unused
  ([setup/SIGNING.md](setup/SIGNING.md)).
- No bundled Tectonic, Chrome or Ollama: the user installs a TeX engine, Chrome or Edge, and Ollama or
  uses a Claude API key; readiness notices explain what is missing.
- Release checks: `npm run release:install-test` installs from the `.dmg` into a temp dir and checks the
  fused build from outside (signature, fuses, trimmed package, start-up, signals);
  `node scripts/release/make-test-build.mjs` runs the full discovery → prepare → approve → fill flow
  against mocks on a test-only copy made from the same `app.asar` (a fused build cannot be driven).
- **CI: GitHub Actions on macOS** runs `npm run check`, `npm run test:security`, `npm audit`,
  Electronegativity and a build; the same checks are local npm scripts. CI runs only when the user pushes.

**Observability.** Local rotating logs (redacted), a "Run history" screen (per source: fetched / new /
errors / quota left), and an AI usage screen (tokens and estimated cost per day).

**Error handling.** Each adapter fails independently; a failing source never blocks others. Network
errors retry with exponential backoff; quota exhaustion pauses that source until the next window. ATS
check failures block the PDF and show the reason. Form-fill failures leave the browser open for the user
to finish by hand.

## 7. Scaling & reliability

Load is per user and small: ~1,000–3,000 company boards polled twice a day (one request each), a handful
of aggregator queries, ≤ 25 tailored applications/day.

| Pressure point | What breaks first | Mitigation |
|---|---|---|
| Aggregator quotas (Adzuna, Jooble) | Free-tier caps | Few broad saved searches; cache results; aggregators only for business roles + slug discovery |
| Board API rate limits | 429s when registry grows | Per-host token bucket, concurrency 5, ETag/If-Modified-Since where supported, poll slow-moving boards daily |
| ATS form changes | Fillers break silently | Selector health check on each fill; fallback "you fill it" mode; fillers versioned per ATS |
| LLM latency/cost | Slow preparation | Haiku for scoring; Sonnet only after the user picks a job; prompt caching for the content pool |
| Local model quality | Weaker rewrites | Grounding verifier catches errors either way; user can switch per task |
| Laptop asleep at scheduled time | Missed run | Catch-up run on wake/start |
| Tracker opened in Numbers | `.xlsx` replaced by `.numbers` | Detect, warn, keep SQLite as source of truth |

## 8. Key decisions & trade-offs

| Decision | Options considered | Chosen | Why / cost |
|---|---|---|---|
| Delivery | Web app · Tauri · **Electron** | Electron | Local data, visible browser automation, keychain, local LaTeX/Ollama all need a desktop app. Electron keeps one language (TS) and runs Playwright natively; Tauri would need a bundled Node/Python sidecar per OS. Cost: ~150 MB installer. |
| Apply mode | Full auto · **assisted** · prepare-only | Assisted (+ prepare-only for Workday/LinkedIn/Indeed) | Protects accounts and reputation, catches AI mistakes, avoids ToS violations. Cost: one click per application. |
| Resume editing | AI edits `.tex` · **structured content → template** | Structured | Layout can't break, escaping is automatic, grounding is enforceable by source ID. Cost: one-time import step. |
| Discovery | Google search · scraping · **public board APIs + aggregators** | Board APIs + Adzuna/Jooble | Free, legal, structured, fresh. Google's API is closing. Cost: coverage limited to companies in the registry; mitigated by auto-growth. |
| DB encryption | FileVault/BitLocker only · **SQLCipher + keychain key** | SQLCipher | Protects data even if disk encryption is off or files are copied/backed up. Cost: native module build per OS. |
| AI | Local only · hosted only · **both** | Both behind one interface | Quality when needed, privacy/free when wanted. Cost: two prompt-tuning targets. |
| Tracker | `.numbers` · Google Sheets · **`.xlsx`** | `.xlsx` | Opens in Numbers and Excel, local. Cost: Numbers wants to re-save as `.numbers`. |
| LaTeX engine (M4) | Bundle Tectonic · **user's install** | User's install | Keeps the app small and the engine updatable by the user; pdflatex is what most users already have. Cost: a prerequisite, explained by a readiness notice. |
| macOS signing (M4) | Developer ID + notarization · **ad hoc** | Ad hoc + published SHA-256 | No paid Apple account for 2–3 users. Cost: right-click → Open once, and macOS asks about the keychain again after each update. |
| CI (M4) | None · **GitHub Actions (macOS)** + local scripts | Both | Same checks on every push and locally. Cost: CI only runs when the user pushes. |

## 9. Future improvements (prioritized)

1. **Workday filler** (assisted, user logs in themselves) — biggest coverage gain for large Canadian employers.
2. **French support** — bilingual content pool and French template for Quebec roles.
3. **Outcome learning** — use tracker statuses to tune match thresholds and which bullets get picked.
4. **Developer ID signing + notarization** (the path exists, unused) and auto-update, once shared beyond 2–3 people.
5. **Optional encrypted sync** between a user's own devices.
6. **Interview prep pack** per application (company summary, likely questions from the JD).
