# M2-3 — Apply orchestrator (builder card)

**Spec:** SYSTEM_DESIGN §2 (Apply orchestrator), §3.2–3.3; SECURITY §4.6.

## Deliverables
1. **Browser host:** `playwright-core` (runtime dep, pinned) driving the **system Chrome or Edge** (`channel`), headed, with a **dedicated persistent Rozgar profile** under userData (never the user's own profile). No Playwright browser download at runtime. Works in the packaged app (verify).
2. **Fillers** for Greenhouse, Lever, Ashby (`job-boards.greenhouse.io`, `boards.greenhouse.io`, `jobs.lever.co`, `jobs.ashbyhq.com` only): name/email/phone/location/links from Profile, resume PDF upload (only the generated, ATS-checked file for that application), cover letter, screening answers by label matching (exact → fuzzy with confidence; unmatched left blank and listed for the user), EEO/self-ID only from Profile (default "prefer not to say").
3. **Stop-before-submit invariant:** no code path clicks submit/apply/send. Enforce three ways: (a) a selector denylist + role/name check before every click, (b) a static test that greps fillers for submit-like selectors/clicks, (c) e2e on mock forms whose submit button records a click → test fails if clicked.
4. **Confirmation detection:** after the *user* submits, detect the ATS confirmation page/URL/text → `applications.markApplied`; otherwise the UI asks "Did you submit?".
5. **Mock ATS forms** in `tests/fixtures/ats/` (realistic Greenhouse/Lever/Ashby markup recorded from public posting pages, trimmed; no personal data), served by a local test server.
6. **Prepare-only** for Workday/LinkedIn/Indeed/other hosts: open the job link in the system browser via `app.openExternal`, nothing filled.
7. `applications.fill` handler (main-side service; wiring in M2-5).

## Acceptance
- e2e: each mock form filled correctly, upload attached, submit never clicked, confirmation detected after a scripted "user" submit.
- Selector-health check reports when a form's structure changed (missing expected fields) instead of filling the wrong fields.

**Files owned:** `src/main/apply/**`, `tests/fixtures/ats/**`, `tests/e2e/apply*.spec.ts`, `package.json` (playwright-core), tests.
