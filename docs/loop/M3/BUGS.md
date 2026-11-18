# M3 — Bug ledger
Carried from M2 (see `docs/loop/M2/REPORT.md`): B2-11, B2-H01, B2-H02, B2-H03, B2-14 → M3-0a; B2-04, B2-12, data.export, cover-letter PDF, B1-02 → M3-0b; B2-15 (motivation UI) → M3-3. Deferred to M4: B2-FA04, B2-09, gstatic requests, 90-day retention, B1-03.

## After M3-0a (orchestrator, 2026-11-17)
- M3-0a merged: B2-11, B2-H01, B2-H02, B2-H03, B2-14 fixed. Migration `0005_m3_0a_questions` (table `application_question`).
- Note: Ashby questions come from the public job page's read-only GraphQL query (`jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobPosting`) — undocumented, may change; failures fall back to `[]`. Revisit if Ashby publishes form fields in the posting API.
- Gap: no e2e exercises question capture (flow seam answers 404) → M3-5 should add one.

## After M3-0b (orchestrator, 2026-11-17)
- Merged: approval gate, cover-letter PDF, B2-04 closed postings, app notices (B2-12), data.export, B1-02 pdf.js worker. Migration `0006_m3_0b_approval_notices`.
- Contract additions beyond the pre-approved list — **approved**: `Application.revision: number`, exports `AppNoticeSchema`, `APP_NOTICE_KINDS`, `GOOGLE_THIRD_PARTY_ACCESS_URL`.
- **B3-01 — `gmail.disconnect` returning `revoked: false` raises no notice** · Low · open → M3-4 (show the result in the Gmail card; optionally raise `gmail_not_revoked`).

## M3-2 review-data gaps (orchestrator decisions, 2026-11-17) → card M3-0c
1. Per-sentence citations don't reach the renderer → add `letterSentences` / answer `sentences` (approved).
2. `saveDraft` doesn't re-check edited text → **by design**: user-typed text is the user's own; the UI says it isn't re-checked.
3. `groundingIssues` lack an area and a resume save wipes letter/answer issues → add `area`, scope replacement (approved).
4. No prepare progress / cancel → pollable `applications.prepareStatus` + `applications.cancelPrepare` (approved).
5. No PDF preview channel → plain-text resume view in M3; revisit in M4.

## B3-02 — Every job in the M3-1 screenshot scores 88 with identical matched skills
- Severity: unknown (triage) · Module: src/main/scoring or the e2e seam fixtures · Found by: orchestrator (screenshot `docs/loop/M3/screens/m3-1-review-light.png`) · Status: open — testers: confirm whether this is a fixture/seam artefact (constant mock score) or real scoring giving the same result for a sales role and a dev role. A "Business Development Associate" matching TypeScript/React/Node.js at 88 looks wrong if scoring is real.

## After M3-0c (orchestrator, 2026-11-17)
- Merged: citations, issue areas, `prepareStatus` / `cancelPrepare`. Migration `0007_m3_0c_citations`.
- Decisions: the real step run order is `questions → score → tailor → ground → render → letter → answers → ats` (accepted; the UI shows run order). Optional `ScreeningAnswer.sentences` reaching fill context/export — accepted.
- **B3-03 — Duplicated cited-paragraph checker** · Low (maintainability, grounding risk if copies drift) · **fixed** (0790fb6): `checkCitedParagraphs(…, { sentences: true })` also returns the kept `{ text, cites }`; the service only adds `citeLabel` (`checkCitedLabelled`); the copy is gone. The m3-0c unit test now checks the option leaves paragraphs/issues unchanged and returns the right sentences.

## After M3-2 (orchestrator, 2026-11-17)
- Merged: application review screen. M3-2's edits to two M3-1 tests (placeholder assertions) — accepted.
- Gap → M3-5: no e2e reaches captured screening questions/answers (mock forms have none); add a fixture posting with questions to the flow seam.
- **B3-04 — Rozgar Chrome's late update check can leak into the next e2e spec** · Low (test isolation) · **fixed** (0790fb6): `tests/e2e/net-guard.ts` `close()` waits for every Rozgar browser pid the preload recorded (10 s, env `ROZGAR_E2E_BROWSER_EXIT_MS`), then kills its tree with a stderr line; a launch closes apps left open; the worker teardown closes the rest; refused browser attempts seen at a close outside a test are dropped (count on stderr). Regression: `tests/e2e/b3-04-teardown.spec.ts`. The M3-2 quit test was removed (redundant).

## After M3-3 (orchestrator, 2026-11-17)
- Merged: content pool, imports, profile (incl. `letterMotivation` → B2-15 closed).
- Decision: no pre-merge import preview in M3 (merge summary + "Show these items" filter is enough); revisit only if the user asks.
- Small fixer launched for B3-03 (duplicate cited checker) and B3-04 (launcher teardown waits for the Rozgar browser).

## After M3-4 (orchestrator, 2026-11-17)
- Merged: settings screen; B3-01 shown in the Gmail card.
- Contract needs decided:
  1. Per-key "last used" → **B3-05** Low, M4.
  2. Ollama status → **approved for M3-5**: `ai.ollamaStatus()` → `{ reachable: boolean, models: string[] }` (loopback only, short timeout); used by onboarding and the AI tab.
  3. Tracker last sync → **B3-06** Low, M4 (`tracker.status`).
  4. AI "effort" per task → not wanted (decision; leave out).
  5. `gmail.disconnect` with `revoked: false` raising the `gmail_not_revoked` notice → **approved for M3-5** (main-side, no contract change).
- **B2-FA04 recurrence:** M3-4 saw 3 M2 specs hit the start-up watchdog at `will-finish-launching` in one full run (passed on re-run). Testers: run the full e2e suite repeatedly and collect the watchdog diagnostics; M4 owns the fix.

## After fixer B3-03/B3-04 (orchestrator, 2026-11-17)
- Merged; B3-03 and B3-04 fixed (0790fb6).
- **B2-FA04 lead:** startup hangs at `will-finish-launching` line up with two full e2e suites running at the same time on this machine (seen by M3-4 and the fixer at the same seconds). Process rule until M4 fixes it: only one agent runs the full e2e suite at a time.

## After M3-5 (orchestrator, 2026-11-17) — all build cards merged
- Merged: first-run setup, readiness notices (LaTeX / Chrome / Ollama), `ai.ollamaStatus`, `gmail.disconnect` → `gmail_not_revoked` notice, 9 UI-driven e2e flows (3/3 runs), `docs/setup/FIRST-RUN.md`, `docs/loop/M3/USER-CHECKLIST.md`, packaged check.
- **B3-07 — Profile answers don't map onto a form's fixed options** · Medium · Module: src/main/tailoring/answers.ts + src/main/apply (matcher) · Found by: M3-5 · Status: open
  - "Are you legally authorized to work…" gets the Profile text "Yes, I am a Canadian citizen." where the form offers Yes/No; protected questions get "I prefer not to answer." where the form offers "Prefer not to respond". The Answers tab flags it and fill leaves the field blank.
  - Expected: for `select`/`boolean`/`multiselect` questions, choose the option that matches the Profile *fact* (authorization yes/no, sponsorship yes/no, prefer-not variants) deterministically; never AI; leave blank only when no option matches.
- Open for the test round: B3-02 (identical scores in screenshot) triage; B2-FA04 watchdog.

# Round 1 — Tester B findings (M3)
Tests: `tests/security/m3-testerB/m3-testerB.test.ts` (open bugs are `it.fails` with the id; 11 hardening checks pass).

## B3-B01 — Captured question with an invisible character inside a sensitive word is sent to the AI
- Severity: High
- Module: src/main/sources/questions/normalize.ts (`cleanText`) + src/main/tailoring/answers.ts (`classifyQuestion`)
- Found by: Tester B (M3 r1) · Status: open
- Repro: `tests/security/m3-testerB/m3-testerB.test.ts` › "B3-B01: …" (2 tests). Greenhouse label `Describe your gen­der identity.` (soft hyphen = `&shy;`, common in HTML-authored labels) or Lever `Tell us about your citi​zenship.`
- Expected: still classified as sensitive (Profile / manual), never an AI draft — as the raw label is (`clean()` *removes* invisible characters, so `gender` / `citizenship` are seen).
- Actual: `cleanText` replaces `\p{Cf}` (soft hyphen, ZWSP, ZWJ, ZWNJ, word joiner, BOM) with a **space** before the label is stored, so the classifier sees `gen der` / `citi zenship`, no rule matches, the "describe… / tell us about…" allowlist matches → the question goes to the AI (MockProvider called). Fix idea: remove (not space) format characters in `cleanText`, or classify on the raw label; consider failing closed when a label had characters removed.

## B3-B02 — A saveDraft that started before a fill lands while the fill runs; the app ends `filled` at an unapproved, never-filled revision
- Severity: Medium
- Module: src/main/applications/service.ts (`saveDraft`)
- Found by: Tester B (M3 r1) · Status: open
- Repro: `tests/security/m3-testerB/m3-testerB.test.ts` › "B3-B02: …": filled + approved email application; `saveDraft(letter)` is awaiting the letter PDF build; a re-fill starts (reserved) and waits in `gmail.createDraft`; the save completes (revision 2, approval cleared, status → `prepared`), then the fill's `markFilled` sets `filled`.
- Expected: the "being filled" refusal holds for the whole save (re-check `reserved` right before `writeDraft`, or reserve the application during a save), as the code comment says ("an edit now would not be what it fills").
- Actual: the check runs only at the start of `saveDraft`. The Gmail draft holds revision 1's text, but the app shows `filled` with revision 2's edited text that was never approved nor sent; a resume save in this window also prunes the revision files a browser fill is about to upload. The gate itself is not bypassed (only approved text is ever filled).

## B3-B03 — `pending-notices.json` is read whole and blocking before any type/size check (a FIFO/device hangs start-up)
- Severity: Low (needs local write access to userData, threat T2)
- Module: src/main/app-notices/store.ts (`importPending`)
- Found by: Tester B (M3 r1) · Status: open
- Repro: `tests/security/m3-testerB/m3-testerB.test.ts` › "B3-B03: …" (mkfifo at the pending file; the read blocks until a writer appears). A symlink to `/dev/zero` would read until memory runs out, at every start.
- Expected: `lstat` first; read only a regular, non-symlink file ≤ 64 KB (size-capped read like `readCapped` in db/export.ts); remove anything else.
- Actual: `readFileSync(file, 'utf8')`, then the `raw.length` check; a read error returns before the `finally` that deletes the file, so a bad file is retried at every start.

## B3-B04 — A cover-letter line starting with `*` loses the star in the PDF (`\\` star form)
- Severity: Low
- Module: src/main/resume/letter.ts (`renderLetter` line join)
- Found by: Tester B (M3 r1) · Status: open
- Repro: `tests/security/m3-testerB/m3-testerB.test.ts` › "B3-B04: …"; letter `What I bring:\n* React dashboards` → `…\\` + newline + `*…`. Verified by compiling with pdflatex: the PDF text reads `React dashboards` (star gone) and the letter ATS check still passes.
- Expected: the PDF text equals the approved text (escape a leading `*` as `{*}`, like `[` → `{[}`; or end lines with `\\{}` / `\newline{}`).
- Actual: `\\` takes the `*` as its star. Not an injection (no control sequence gets through — the hostile-letter test passes and compiles in the sandbox), but the uploaded PDF differs from what the user approved.

## B3-B05 — `data.export` writes decrypted self-ID / salary / sponsorship to a plaintext zip without re-auth
- Severity: Medium (orchestrator decision)
- Module: src/main/reauth/handlers.ts (`reauthActionFor`), src/main/index.ts (`data.export`)
- Found by: Tester B (M3 r1) · Status: open — decision needed
- Repro: `tests/security/m3-testerB/m3-testerB.test.ts` › "B3-B05: …" (`reauthActionFor('data.export')` is null).
- Expected (proposal): gate export like `data.wipe` / key replace (Touch ID / password): it removes the field-level encryption of the "very high" Profile fields (SECURITY §1, §4.1) and writes them to any folder, including cloud-synced ones. If the decision is "the native save dialog is enough", mark wontfix and delete the test.
- Actual: anyone at an unlocked session (or a compromised renderer plus one Save click) gets everything in one file. The archive holds no secrets / tokens (canary scan holds).

## Round 1 triage — Tester B findings (orchestrator, 2026-11-17)
| Bug | Decision |
|---|---|
| B3-B01 (High) | Question capture must **remove** default-ignorable/format characters (soft hyphen, ZW space/joiner/non-joiner, BOM, bidi controls, word joiner) — never turn them into spaces — before classification; classification runs on the same normalised + confusable-folded text as answers do. Add the variants as tests. |
| B3-B02 | `saveDraft` takes the per-application fill lock for its whole duration (refuse if a fill starts or is running; a fill refuses while a save runs); resume saves must not delete files a running fill uses. |
| B3-B03 (Low) | `importPending`: `lstat` first; only a regular file ≤ 64 KB is read (no symlinks/FIFOs/devices); always delete/rename it after an attempt, even on read errors. |
| B3-B04 (Low) | Letter PDF: emit line breaks so a following `*` or `[` can't be parsed as an option (e.g. `\\{}` / `\newline` + `\relax`); add an ATS text check comparing the extracted text to the approved letter text. |
| B3-B05 | **User decision (2026-11-17): `data.export` requires Touch ID / OS password** (re-auth action kind `data.export`, reason "export your data including encrypted profile fields"); UI explains it; cancel exports nothing. |

- B3-B01 fixed (47d97b2): `cleanText` removes `\p{Cf}` + `\p{Default_Ignorable_Code_Point}` (never a space); `classifyQuestion` strips them too. Tests: `tests/security/m3-testerB` (2), `tests/security/m3-fixerF1/m3-f1.test.ts` (15 invisibles × 6 words, options).
- B3-B02 fixed (47d97b2): `saveDraft` holds the application (`saving`) for its whole run; `reserveFill`/`checkFillAllowed` refuse with `SAVING_MESSAGE`; re-check of `reserved` before `writeDraft`. Tester test adjusted to the triage (fill refused, save lands unapproved).
- B3-B03 fixed (47d97b2): `importPending` lstat → regular file ≤ 64 KB only, `O_NOFOLLOW|O_NONBLOCK` + fstat, capped read; always removed (a directory is renamed aside). `db/export.ts` `readCapped` opens non-blocking too. Tests: tester FIFO test; symlink / directory / oversize in `m3-f1`.
- B3-B04 fixed (47d97b2): letter line breaks are `\\{}`; `letter_text` ATS check also compares `*`, `[`, `]`. Tests: tester test, `m3-f1` (render, ATS, pdflatex compile); tester brace-count test now strips `\\` first.
- B3-B05 fixed (47d97b2): re-auth action `data.export` (main-only, no contract change), denied message "… Nothing was exported."; DataPanel explains the prompt and titles the error "Nothing was exported". e2e: `m3-4-settings.spec.ts` export (cancel, then confirm; Touch ID stubbed).
- B3-07 fixed (47d97b2): `structuredAnswer(question, profile, {kind, options})` maps select/multiselect/boolean answers onto the form's option via the matcher's fact rules + `chooseOption` (authorization, sponsorship incl. "without sponsorship", relocation, self-ID, gender), "Are you a Canadian citizen (or PR)?", prefer-not variants; blank when no single option matches; saved answers kept unless they map. Matcher `chooseOption` maps a stored decline text onto the decline option. Tests: `tests/unit/tailoring/choice-options.test.ts` (Geotab fixture); `questions-prepare` expectations updated.

## After Fixer M3-F1 (orchestrator, 2026-11-17)
- Merged: B3-B01–B05, B3-07 fixed. Deviations accepted: (1) during a running save, a fill is refused (save wins; the triage rule), Tester B's assertion updated accordingly; (2) `tailoring/service.ts` passes captured `options` to `structuredAnswer`.
- **B3-08 — "accommodation" questions are classified as disability** · Low · open → fix round 2 (e.g. "Do you need accommodation for the interview?" should go to a Profile/manual accommodation answer, not the disability self-ID answer).
- Full e2e not yet run on the merged result (Tester A owns full runs this round) — run at the next merge.

# Round 1 — Tester A findings (M3)
Functional / UI / end-to-end walk of the merged app (m3-work @ 6b8eb30) at 1024×700, keyboard and mouse.
New tests: `tests/e2e/m3-testerA-{setup,review,data}.spec.ts` (+ `m3-testerA-harness.ts`, seams
`tests/integration/m3-testerA/seams.ts`), `tests/unit/renderer/testerA/review-and-lists.test.tsx`.
Open findings are `test.fail` / `it.fails` with their id.

**B3-02 triage — verdict: e2e seam artefact, not a scoring bug.** The M2/M3-5 flow seams script the
AI with one constant `score` extraction for every posting (`requiredSkills: TypeScript, React, Node.js,
PostgreSQL, CI/CD, GitLab CI, Playwright`, `niceToHave: Kubernetes, Redis, Go`); the deterministic
matcher then gives every job round(100·(2·7+1)/(2·7+3)) = 88 with the same chips. With per-posting
extractions (Tester A seams: sales skills for sales/admin titles) real scoring gives the Business
Development role a low score with Salesforce etc. as missing, and leaves it out of the queue
(`m3-testerA-review.spec.ts` "B3-02 triage", passing). Suggest closing B3-02; optionally vary the seam's
score reply per posting so screenshots stop suggesting identical scores.

## B3-A01 — Empty queue after a first search with no AI set up: says "import your resume", not "not scored"
- Severity: Medium
- Module: src/renderer/src/screens/review (empty state), src/renderer/src/screens/onboarding (discovery step)
- Found by: Tester A · Status: open
- Repro: `tests/e2e/m3-testerA-setup.spec.ts` "B3-A01"; `tests/unit/renderer/testerA/review-and-lists.test.tsx` "B3-A01". Skip every setup step (defaults: Claude for every task, no key) → Find jobs now → Finish setup.
- Expected / Actual: the postings found could not be scored (`scoring` error in the run), so they sit unqueued under "More matches (not queued)", and the setup step shows "Done". Expected: the queue says the found postings could not be scored and points to Settings, AI. Actual: "Nothing to review right now. Run discovery… import it in Content first." The only hint is "N problems" in the discovery panel.

## B3-A02 — Setup counts every discovery error as a "source" ("8 sources had a problem")
- Severity: Low
- Module: src/renderer/src/screens/onboarding/steps.tsx (DiscoveryStep)
- Found by: Tester A · Status: open
- Repro: `tests/e2e/m3-testerA-setup.spec.ts` "B3-A02".
- Expected / Actual: the step says "Rozgar searches 5 sources"; after a run with 7 failing company boards (2 sources) and a scoring error it said "8 sources had a problem"; after a run whose only error is scoring it says "1 source had a problem" (`plural(lastRun.errors.length, 'source')`). Expected: count sources, or say "N problems".

## B3-A03 — Setup links to a full screen leave no way back to the setup until the next start
- Severity: Medium
- Module: src/renderer/src/screens/onboarding, shell
- Found by: Tester A · Status: open
- Repro: `tests/e2e/m3-testerA-setup.spec.ts` "B3-A03". In the setup click "Content" (or "Profile", "Settings, AI", "Open the review queue", "Leave setup for now").
- Expected / Actual: the setup has no sidebar entry and no screen links back to it, so a user who followed a "do it on its full screen" link cannot continue the setup in this session (only a restart reopens it). Expected: a "Continue setup" entry (sidebar or notice) while the setup is unfinished.

## B3-A04 — A scheduled catch-up search runs at the second start while the setup is still open
- Severity: Low
- Module: src/main/scheduler (start-up catch-up) / onboarding
- Found by: Tester A · Status: open
- Repro: `tests/e2e/m3-testerA-setup.spec.ts` "B3-A04". First start → import resume → quit at step 3 → start again.
- Expected / Actual: a catch-up run starts at once (default schedule 09:00/17:00) before the user chose an AI or reached "Find your first jobs"; it fails scoring and the last step already shows a finished search. Expected: no scheduled/catch-up run until the setup is finished (or at least until AI is set up).

## B3-A05 — At 1024×700 the queue cuts every job title to a few letters, with no tooltip
- Severity: Medium
- Module: src/renderer/src/screens/review (table columns), ui/Table
- Found by: Tester A · Status: open
- Repro: `tests/e2e/m3-testerA-review.spec.ts` "B3-A05"; `review-and-lists.test.tsx` "B3-A05". Visible as "Head of …", "Lead So…", "Lead, S…", "QA Anal…".
- Expected / Actual: at the minimum supported size every title in the Role column is ellipsised to ~8–10 characters (the detail panel takes most of the width) and the cell has no `title`; jobs can only be told apart by selecting them. Expected: readable titles (wrap to two lines, a narrower detail panel, or at least a tooltip).

## B3-A06 — The open Applications list does not pick up tracker statuses after a sync
- Severity: Medium
- Module: src/renderer/src/screens/applications/ApplicationsScreen.tsx
- Found by: Tester A · Status: open
- Repro: `tests/e2e/m3-testerA-review.spec.ts` "B3-A06"; `review-and-lists.test.tsx` "B3-A06". Open Applications → set Interview in Tracker.xlsx → switch back to Rozgar (main syncs on focus).
- Expected / Actual: USER-CHECKLIST §5 says "switch to the window … Applications shows it under Interview". The list loads once on mount and re-reads only when a "Did you submit?" entry changes, so it stays stale until the user leaves and comes back. Expected: re-read on window focus / after a sync. (Main's focus sync is also throttled to once per 30 s.)

## B3-A07 — USER-CHECKLIST §3 asks to check that "the PDF opens and looks right"; the app cannot open it
- Severity: Medium (doc vs app; the user cannot see the resume/letter PDF that gets uploaded)
- Module: docs/loop/M3/USER-CHECKLIST.md (or a PDF view in M4, cf. M3-0c decision 5)
- Found by: Tester A · Status: open
- Repro: `tests/e2e/m3-testerA-review.spec.ts` "B3-A07".
- Expected / Actual: the review screen has only the ATS table and "Show the resume as plain text"; there is no way to open the generated resume or cover-letter PDF. Fix the checklist step (e.g. check the plain-text view; open the PDF where it is attached on the form / in the Gmail draft) or add a PDF view.

## B3-A08 — The notice bar shows a new notice up to a minute late
- Severity: Low
- Module: src/renderer/src/ui/notices.tsx
- Found by: Tester A · Status: open
- Repro: `tests/e2e/m3-testerA-data.spec.ts` "B3-A08". Settings → Tracker → choose a folder inside `…/Dropbox/…`.
- Expected / Actual: main raises `tracker_cloud_folder` at once and the Tracker tab warns, but the global bar polls every 60 s (or on window focus), so it appears only later. Expected: reload notices after actions that can raise one (tracker folder, Gmail disconnect), or poll faster.

## B3-A09 — The setup's "What you want in your next job" goes word for word into every cover letter
- Severity: Medium (misleading wording: text the user writes for themselves ends up in letters to employers)
- Module: src/renderer/src/screens/onboarding/steps.tsx (ProfileStep)
- Found by: Tester A · Status: open
- Repro: `tests/e2e/m3-testerA-setup.spec.ts` "B3-A09".
- Expected / Actual: the field is `Profile.letterMotivation`, which the Profile screen correctly calls "Cover letter motivation … used word for word as the motivation paragraph of every cover letter". The setup asks "What you want in your next job (optional)" with "Cover letters may use them as written", inviting wishes (remote only, salary) that are then pasted into every letter. Expected: the Profile label and wording.

## B3-A10 — At 1024×700 the approve button is pushed out of view by the blank-questions warning
- Severity: Low
- Module: src/renderer/src/screens/application/model/approval.ts, SignOff.tsx
- Found by: Tester A · Status: open
- Repro: `tests/e2e/m3-testerA-review.spec.ts` "B3-A10" (Geotab posting, 9 required blanks).
- Expected / Actual: every blank required question is listed in one long sentence above the button (bottom at 768 px in a 700 px window). Expected: a count plus a link to the Answers tab (which already marks them).

## B3-A11 — FIRST-RUN / USER-CHECKLIST wording that does not match the app
- Severity: Low
- Module: docs/setup/FIRST-RUN.md, docs/loop/M3/USER-CHECKLIST.md
- Found by: Tester A · Status: open
- Repro: manual (read against the app and docs/setup/GMAIL.md).
- Expected / Actual: (1) FIRST-RUN §4 "It cannot read or send your email" and the checklist "(only 'create drafts' permission)": the granted scope is `gmail.compose`, which Google's consent screen shows as "Manage drafts and send emails" (GMAIL.md says so correctly); say that Rozgar's code only creates drafts. (2) Both docs say "AI request preview"; the button is "Preview what is sent to the AI". (3) Checklist §3 "**Approve**": the button reads "I reviewed this: approve version N".

## B3-A12 — Unsaved edits are lost without a prompt when the window closes (and when a setup step is skipped)
- Severity: Low
- Module: src/main (window close) / ui router guard; onboarding ProfileStep
- Found by: Tester A · Status: open
- Repro: manual. (a) Profile: change City, do not save, press ⌘Q → Rozgar quits, the change is gone, no prompt (same for an edited letter / answers on the review screen). (b) Setup, "Your details": type a name and email, click "Skip this step" → the typing is discarded silently.
- Expected / Actual: the in-app guard ("Leave without saving?") covers in-app navigation only (router comment: "Closing the window is not covered (main owns that)"), and main has no close guard. Expected: the same prompt on close/quit, and on Skip with unsaved typing.

## B3-A13 — Flaky e2e: m3-1 keyboard walkthrough expects the heading "Application" while the screen is still loading
- Severity: Low (test only)
- Module: tests/e2e/m3-1-ui.spec.ts:294
- Found by: Tester A · Status: open
- Repro: full e2e run 2 of 3 (2026-11-17): `expect(getByRole('heading', { level: 2, name: 'Application' })).toBeFocused()` → element not found. The application screen titles itself "Application" only while loading and "Review and approve" once the stored draft is read; when the read wins the race the heading name has already changed. Runs 1 and 3 passed.
- Expected / Actual: assert on `#screen-title` (or either name), not the transient loading title.

Full e2e ×3 (Tester A, the only full-suite runner this round): run 1 176 passed / 68 skipped; run 2 173 passed, 1 failed (B3-A13), 2 did not run (serial rest of m3-1), 68 skipped; run 3 176 passed / 68 skipped. The only start-up watchdog lines (3 per run) come from `m2-fixerG-watchdog.spec.ts`, which provokes them on purpose; no B2-FA04 hang seen.

**Checked and fine:** quitting halfway (real app restart) resumes the setup at the same step; queue filters (search, minimum match, sort by date, province incl. country-wide remote by design, clear filters); closed postings view and badges, still preparable; keyboard skip; prepare progress in run order + cancel (nothing stored, preparing again works); unsaved guard on the review screen and Profile ("Stay" keeps, "Leave" discards); a choice answer saved → new version, approval cleared, main refuses fill; "Did you submit?" → No keeps Filled and clears the sidebar count, mark applied later → tracker row, submitted application locked; text-file import (untrusted badge), edit + lock survives a master re-import; Profile sections incl. https-only links, salary min/max, motivation counter capped at 1500; re-auth cancelled for Remove key, Gmail disconnect and wipe changes nothing; export zip has the data and no key; a dismissed notice stays dismissed; French / closed / email flags (renderer).

## Round 1 triage — Tester A findings (orchestrator, 2026-11-17)
- **B3-02 closed** (e2e seam artefact; real scoring verified by Tester A).
| Bug | Decision |
|---|---|
| B3-A01 | When jobs exist but none are scored because no AI is configured, the queue's empty state says so and links to Settings → AI / setup step 3 (not "import your resume"). |
| B3-A02 | Count distinct sources with problems, list errors separately. |
| B3-A03 | Links from setup open the full screen with a visible "Back to setup" bar (route param), and return to the same step. |
| B3-A04 | Low → **M4** (scheduler only after setup is finished needs main to know setup state; accepted for M3). |
| B3-A05 | Queue table at 1024×700: titles wrap to 2 lines (no truncation to a few letters); full title in `title` attribute and accessible name. |
| B3-A06 | Applications list re-reads on window focus, after tracker sync / discovery completion, and on a 30 s interval while visible. |
| B3-A07 | **Contract change approved:** `applications.openArtifact({ applicationId, kind: 'resume_pdf' \| 'cover_letter_pdf' })` → `{ ok: true }`; main resolves the file only inside the artifacts dir (existing `resolveUploadArtifact` rules), opens it with the OS viewer (`shell.openPath`), PDFs only. Review screen gets "Open resume PDF" / "Open cover-letter PDF". e2e stubs `shell.openPath`. |
| B3-A08 | Refetch notices immediately after actions that can raise them (settings save, tracker folder change, disconnect, wipe, discovery run end) in addition to the interval. |
| B3-A09 | Setup field becomes "Cover-letter paragraph (used word for word in every letter)" with an example and a live preview of where it appears; empty by default. |
| B3-A10 | Sign-off column: approve button stays visible (sticky) at 1024×700; the blank-required warning is collapsible. |
| B3-A11 | Docs: Gmail permission described accurately (`gmail.compose`: Rozgar's code only creates drafts; Google's permission technically allows sending, Rozgar never does); UI and docs use the same name for the AI preview. |
| B3-A12 | Unsaved-edit prompt on window close (`beforeunload` handled in renderer + main close confirmation via existing guard) and on "Skip this step". |
| B3-A13 | Fix the flaky assertion (wait for the stable heading). |
| B3-08 | "accommodation" questions → Profile/manual accommodation answer, not disability self-ID. |

- B3-A07 — fixed (f51e445) by Fixer M3-F3: `applications.openArtifact({ applicationId, kind: 'resume_pdf' | 'cover_letter_pdf' })` → `{ ok: true }` (`src/main/applications/open-artifact.ts`: `resolveUploadArtifact` + no symlink, no hard link, `<artifactsDir>/<applicationId>/<rev>/` only; `shell.openPath` injected). "Open resume PDF" (ATS card) / "Open cover-letter PDF" (letter tab). Tests: `tests/security/m3-fixerF3/open-artifact.test.ts`, `tests/unit/renderer/application/open-pdf.test.tsx`, e2e `m3-testerA-review.spec.ts` "B3-A07 (fixed)". USER-CHECKLIST §3 left to Fixer M3-F2.
- B3-A01 — fixed (8fd6419) by Fixer M3-F2: the empty queue reads `jobs.list(new)` + the last run; with unscored postings it says "Discovery found N postings, but they could not be scored…" (+ the run's scoring error) with **Open Settings, AI** (new optional route param `settings: { section }`), **Set up AI in the setup (step 3)** while the setup is pending, and "Show the N postings". Tests: `testerA/review-and-lists.test.tsx` "B3-A01", e2e `m3-testerA-setup.spec.ts` "B3-A01", `m3-f2-screens.spec.ts`.
- B3-A02 — fixed (8fd6419): `runProblems()` counts distinct job sources ("2 sources had a problem (Greenhouse, Lever)") and lists other problems (Scoring…) one per line, with "choose where AI runs" when AI is not set up. Tests: `tests/unit/renderer/m3-f2.test.tsx`, e2e "B3-A02".
- B3-A03 — fixed (8fd6419): `RouteLocation.via` (router UI kit): setup links, "Open the review queue" and "Leave setup for now" navigate with `via: 'onboarding'`; the shell shows a "Back to setup" bar on every screen until the user is back in the setup (same step, from stored progress). Tests: `m3-f2.test.tsx`, e2e "B3-A03".
- B3-A05 — fixed (8fd6419): titles wrap to two lines (line clamp) with the full title as `title`; at ≤1100 px the list gets more width (`1.25fr / minmax(280px, .85fr)`), narrower Location / Posted columns. Tests: unit + e2e "B3-A05", `m3-f2-screens.spec.ts` (min title width > 120 px).
- B3-A06 — fixed (8fd6419): Applications re-reads on window focus (and again 4 s later, after main's focus sync) and every 30 s while visible. Tests: unit + e2e "B3-A06".
- B3-A08 — fixed (8fd6419): `call()` fires `refreshNotices()` after `settings.set`, `settings.chooseTrackerFolder`, `gmail.connect/disconnect`, `data.wipe`, `discovery.runNow`; DiscoveryPanel / setup step fire it when a run ends; NoticeBar listens. Tests: `m3-f2.test.tsx`, e2e `m3-testerA-data.spec.ts` "B3-A08".
- B3-A09 — fixed (8fd6419): setup field "Cover-letter motivation paragraph (used word for word in every letter; optional)", hint with an example and "every cover letter", live letter preview; step summary reworded. Tests: `m3-f2.test.tsx`, e2e "B3-A09".
- B3-A10 — fixed (8fd6419): the warning is a count only; the questions are in a collapsible "Show the N blank questions" list with "Answer them in the Answers tab"; the approve button sits in a sticky bar. Tests: e2e "B3-A10", `m3-f2-screens.spec.ts`; `approval-actions.test.ts` / `application/screen.test.tsx` updated to the new wording.
- B3-A11 — fixed (580e5b4): FIRST-RUN §2/§4 and USER-CHECKLIST: `gmail.compose` described as Google shows it ("Manage drafts and send emails"; Rozgar only creates drafts), "Preview what is sent to the AI", "I reviewed this: approve version N", "I submitted it: mark as applied", §3 uses "Open resume PDF" / "Open cover-letter PDF", Back to setup, close prompt, tracker read-back timing, export re-auth. UI Gmail text in setup / Settings says the same. Manual check: each named button/label compared against the renderer source.
- B3-A12 — fixed (580e5b4): the router blocks `beforeunload` while any navigation guard is active; main (`src/main/index.ts`): `guardUnsavedClose(win)` answers `will-prevent-unload` on a window close with the native "Leave without saving?" box (Leave → `win.destroy()`, Stay → keep), reloads go ahead as before; `before-quit` now closes the windows first (`closeWindowsForQuit`, 5 s fallback for a hung renderer) so "Stay" cancels the quit before services stop. Setup "Your details": Skip/Back/rail/finish ask "Leave this step without saving?" when typed but unsaved. Tests: `m3-f2.test.tsx`, e2e `m3-f2-close-guard.spec.ts`.
- B3-A13 — fixed (580e5b4): `m3-1-ui.spec.ts` waits for the "Review and approve" heading.
- B3-08 — fixed (bcb74bf) by Fixer M3-F3: new answer field `accommodation` (user's saved answer, else blank; never the AI); a question that names a disability stays `disability`. Tests: `tests/unit/tailoring/b3-08-accommodation.test.ts`.

## Fix assignment (round 2)
- **Fixer M3-F2 — renderer UX + docs:** B3-A01, A02, A03, A05, A06, A08, A09, A10, A11, A12, A13. Owns `src/renderer/src/**` (except the A07 buttons), `docs/setup/FIRST-RUN.md`, `docs/loop/M3/USER-CHECKLIST.md`, renderer tests, M3 e2e specs. **Owns full e2e runs.**
- **Fixer M3-F3 — main:** B3-A07 (channel + the two buttons in `screens/application/`), B3-08. Owns `src/main/applications/**`, `src/main/tailoring/answers.ts`, contracts (A07 only), `src/renderer/src/screens/application/` (buttons only). Targeted e2e only.

## After Fixer M3-F3 (orchestrator, 2026-11-17)
- Merged: `applications.openArtifact` (B3-A07), B3-08.
- **B3-09 — A resume PDF that failed the ATS check can't be opened for viewing** · Low · open. Decision: viewing should be allowed (it helps the user see why it failed); uploading stays refused. Do in the next fix round if there is one, otherwise M4.

# M3 exit check findings
Exit checker (functional + security, m3-work @ 4f16bdb). New tests: `tests/security/m3-exit/m3-exit.test.ts` (25, fresh variants of B3-B01–B05, B3-07, B3-08, B3-A07), `tests/e2e/m3-exit.spec.ts` (5: B3-A08 OneDrive, B3-A12 letter edit Stay / Leave + restart / clean quit / hung renderer), `tests/unit/renderer/m3-exit/empty-queue.test.tsx` (B3-X01, `it.fails`).
Suites: `npm run check` run 1: 6602 passed, 1 failed (Tester A's B3-A01 unit test, flaky: see B3-X01; it also failed 1 of 3 standalone runs); run 2 (with the new tests): 6630 passed + 1 expected fail. `npm run test:security` 4177 passed. `npm run test:e2e` (once) 184 passed / 68 skipped, 0 failed; `m3-exit.spec.ts` 5/5.
**Every round-1 fix holds** with fresh variants: Cyrillic / combining / Hangul-filler / fullwidth / entity-encoded labels (B3-B01); fill-then-save, a failed save, overlapping saves (B3-B02); dangling / directory symlink, empty and forged pending files (B3-B03); letter lines starting `* [ ] { % \ ~`, compiled with pdflatex, `letter_text` passes (B3-B04); export re-auth (B3-B05); long-form / upper-case / reversed / punctuated / invisible-char options never pick the opposite fact and never reach the AI (B3-07); five more accommodation wordings (B3-08); symlinked app / revision folders, `..` paths, `.pdf.app` / `.command`, hostile ids and kinds for `openArtifact` (B3-A07); close guard with Stay / Leave on a review-screen letter edit, clean quit with no prompt, quit with a hung renderer exits in about 5.6 s (B3-A12); OneDrive folder notice shows at once (B3-A08). Critical sweep: no HTML sinks in the renderer, production CSP unchanged, approval checked in main for fill and Gmail draft (`limitsCheck` / `loadForFill` / `createEmailDraft`), no wording implying Rozgar submits or sends, net guard enforced in every e2e, no `rozgar Safe Storage` keychain item left. **No Critical or High.**

## B3-X01 — Empty queue shows the "import your resume" hint while it is still counting unscored postings (flaky B3-A01 unit test)
- Severity: Low
- Module: src/renderer/src/screens/review/ReviewScreen.tsx (`EmptyQueue`)
- Found by: M3 exit checker · Status: open → M4
- Repro: `tests/unit/renderer/m3-exit/empty-queue.test.tsx` (`it.fails`); also `tests/unit/renderer/testerA/review-and-lists.test.tsx` "B3-A01" fails about 1 run in 3 (it failed the first full `npm run check`).
- Expected / Actual: while `jobs.list(new)` + `discovery.history` load, `found.data` is undefined, so `unscored` is 0 and the generic "import it in Content first" text renders, then switches to the B3-A01 note. Expected: no hint (or a neutral one) until loaded; the Tester A test should `waitFor` the note.

## B3-X02 — USER-CHECKLIST §5 "at most about 30 s" isn't reliable: a focus within 30 s of the last sync is skipped and nothing syncs later
- Severity: Low (checklist vs app; workaround: switch away and back again, or run a search)
- Module: src/main/sync/service.ts (`focusInterval`), src/main/index.ts (`browser-window-focus`), docs/loop/M3/USER-CHECKLIST.md §5
- Found by: M3 exit checker · Status: open → M4
- Repro: code reading. Start Rozgar (startup sync), open Applications, edit `Tracker.xlsx` and switch back within 30 s: `sync('focus')` returns null; the renderer's 30 s re-read only re-reads SQLite; no sync runs until another focus at least 30 s after the last sync.
- Expected / Actual: a trailing sync once the throttle window ends (or on the renderer's 30 s tick), or the checklist says "if it hasn't updated, switch to Rozgar again after 30 s".

**Checklist walk (fixtures/mocks):** every named button and label in USER-CHECKLIST matches the renderer and main (Set up Rozgar, Back to setup, Find jobs now, Finish setup, Prepare application, Open resume PDF / Open cover-letter PDF, I reviewed this: approve version N, Fill the application form, Create Gmail draft, I submitted it: mark as applied, Preview what is sent to the AI, Show the N blank questions + Answers tab link, Stay in Rozgar, Export with re-auth, Delete everything). Mismatches: §5 timing (B3-X02); §3 a resume that failed ATS can't be opened (B3-09, known). Cosmetic, not filed: the AI preview dialog title "Preview what will be sent to the AI" vs the button "Preview what is sent to the AI"; §1 "says how many entries were added" reads "N entries from your resume are in your content pool".

## Hand-off (orchestrator, 2026-11-17)
- B3-X01 fixed by the orchestrator (53422ec): spinner while the empty queue loads; test rewritten to assert no generic hint during and after loading; 5/5 runs green.
- Carried to M4: B3-X02, B3-09, B3-A04, B3-05, B3-06, B2-FA04, cosmetic wording items.
