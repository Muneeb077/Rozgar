# M2 — Bug ledger
Carried from M1 (fixed in wave A): B1-RC01, RC02 (M2-0a); B1-RC03, RC04, RC05, B1-08 (M2-0b). Deferred: B1-04 (M3), B1-02 (M3), B1-03 (M4).

## B2-01 — Pre-planted Node compile-cache entries are read before the env refusal runs
- Severity: Low · Status: **accepted risk** (orchestrator) · Found by: M2-0b fixer
- `NODE_COMPILE_CACHE` is now refused (no cache written), but Node reads existing cache entries for `out/main/index.js` before app code runs. Exploit needs an attacker who already controls the user's launch environment *and* can write files as the user (same class as NODE_OPTIONS, which fuses block). Electron 45 has no fuse for it. Revisit when Electron adds one; code signing + notarization (M4+) raises the bar further.

## B2-02 — Tracker worker watchdog is fragile under load (B1-04 pulled forward)
- Severity: Medium · Module: src/main/tracker/excel-host.ts · Found by: M2-0a fixer · Status: **assigned to M2-5**
- The RSS watchdog counts main-thread memory churn as worker growth; under load it can kill the worker by mistake or too late, and once a worker hit its V8 limit and aborted the test process. **Decision:** M2-5 moves the ExcelJS host to Electron `utilityProcess` (separate OS process, crash-isolated, real per-process memory accounting) when wiring the tracker into main, keeping the host interface; Vitest uses `child_process.fork` with the same protocol. B1-04 is closed by this.

## M2-4 follow-ups (orchestrator decisions)
- `gmail.status.reconnectNeeded: boolean` — **approved** (card required a reconnect state).
- `gmail_client_id`, `gmail_client_secret` added to `SECRET_NAMES` — **approved** (otherwise the user can't configure Gmail). `secrets.test` for them returns a fixed "use Connect Gmail" message.
- **B2-03 (Medium):** Google's token and revoke endpoints are standard OAuth endpoints that expect `application/x-www-form-urlencoded`; M2-4 posts JSON (only verified against the fake). **Approved contract change:** add `postForm(url, fields: Record<string,string>, options?)` to the `HttpClient` contract (`src/shared/contracts/job.ts`) and implement it in `src/main/net/http.ts` with the same guarantees as `postJson`; switch token/refresh/revoke to it; make the fake Google reject JSON on those endpoints so the tests prove it.

## B2-04 — Postings removed from a board are never closed
- Severity: Low · Module: src/main/discovery · Status: open (deferred; needs a `closed` review state → contract change, decide in M3 with the UI)
- `last_seen_at` is recorded; stale postings stay in the queue until skipped.

## B2-05 — Unidentified one-off failure in a combined tailoring test run
- Severity: Low · Found by: M2-2 builder · Status: open — testers: run the tailoring unit + security files repeatedly (incl. concurrently) and identify it.

## B2-06 — Grounding false-rejection rate is unmeasured
- Severity: Medium (product quality) · Module: src/main/tailoring/grounding.ts · Status: open — testers: build a corpus of ≥ 50 *legitimate* rewordings (synonyms, reordering, tense, merging clauses, adding job keywords that ARE in the pool) and measure how many the verifier wrongly rejects. Target ≤ 10 %. Over-strict grounding silently turns every tailored resume back into the master resume.

---
# Round 1 triage — Tester B findings (orchestrator)
Details in `bugs-testerB.md`. All approved. B2-05 = test-only flake (fix the assertion). B2-06 measured 8.9 % (meets target; B2-B09 should lower it).

**User product decision (2026-11-12): skill addition to bullets** — a rewrite may add a pool skill **only if the same entry (job/project: any of its bullets, title, or tech fields) already mentions that skill**. Otherwise the skill goes only to the Skills section. This replaces the "never add" behaviour.

| Bug | Decision |
|---|---|
| B2-B01 (High) | Every lexicon/pool/job-skill term is detected in the rewrite **case-insensitively on word boundaries**; each detected term must be grounded per the entry rule above. Proper-noun/employer detection also runs on lower-case tokens that match known employers/places/languages (e.g. "at google", "spanish"). |
| B2-B02 | Ambiguous aliases (`go`, `next`, `net`, `node`, `spring`, `rust`, `swift`, `react` …) are grounded only by their technical form in the source (`Go`/`Golang`, `Next.js`, `.NET`, `Node.js`, `Spring Boot` …) or by pool skills; ordinary English uses never ground them. |
| B2-B03 | Add Canadian/British spellings and the listed credential/scope/leadership words; normalize all Unicode digits (`\p{Nd}`) and number words ("a thousand") before number checks. |
| B2-B04 | Cover letter / open answers: job-text words are allowed only as the company name and the job title used to *refer to the role*; any technology, employer or seniority claimed *about the user* must be grounded in the pool. "As a Senior Engineer" (self-description) is rejected unless the pool has that title. |
| B2-B05 | Broaden the sensitive-question classifier (all listed phrasings + tests per category); unknown questions mentioning protected categories, legal status, pay, age, criminal record or health go to **Profile/"prefer not to say"**, never the AI. Second line: reject AI answers that assert authorization, salary, age, or identity. |
| B2-B06 | Re-auth grace and prompt-sharing are **per action kind**; a different action never joins an open prompt (queue it); the prompt result is discarded if the requesting window closed. |
| B2-B07 | **Contract change approved:** `gmail.disconnect` output gains `revoked: boolean`; local deletion still happens but the result says whether Google revoked; only Google's `invalid_token` counts as already revoked; reconnect checks the old-token revoke result. |
| B2-B08 | Loopback receiver never aborts on bad requests (answer 400, keep waiting until state-valid callback or timeout). |
| B2-B09 | Number equivalence used consistently in all checks (`12k` = `12,000`, `1.2M` = `1,200,000`, `$2 million`); `million/thousand/k/M` are number units, not skills or scope words. |
| B2-B10 | Score evidence: ignore stop-words/very common words; a skill matches only via pool skills, lexicon terms, or ≥ 2-word phrases with a non-stop-word. |
| B2-B11 | Registry growth ≤ 100 new boards per run (FIFO backlog); a 404-archived board is not re-added for 30 days; company names prefer board API/registry names over aggregator labels. |
| Notes | `settings.set` turning **off** `ai.localOnly` (or switching a task to Claude) requires re-auth; first-time `secrets.set` calls for the same name are serialized; refresh-token response scope is re-checked. |

## Fix assignment (round 1)
- **Fixer M2-A — tailoring/scoring:** B2-B01–B05, B2-B09, B2-B10, B2-05 test, the skill-addition decision. Owns `src/main/{tailoring,scoring,content}/**` + tests (incl. `tests/security/m2-testerB/` grounding/prose/answers files, `tests/security/tailoring/`).
- **Fixer M2-B — gmail/reauth/discovery/settings:** B2-B06, B07, B08, B11 + notes. Owns `src/main/{gmail,reauth,discovery,repos,settings}/**`, `src/shared/contracts/ipc.ts` (gmail.disconnect output only) + tests. Starts when a slot frees (M2-3 still building).

## Fixer M2-A status (round 1)
- B2-B01 — fixed (dc496d5) · B2-B02 — fixed (dc496d5) · B2-B03 — fixed (dc496d5) · B2-B04 — fixed (dc496d5) · B2-B05 — fixed (dc496d5) · B2-B09 — fixed (dc496d5) · B2-B10 — fixed (dc496d5)
- B2-05 — fixed (dc496d5), test-only: assertions strip the random boundary; 5 consecutive tailoring runs green.
- Skill-addition decision — implemented (dc496d5); tests in `tests/unit/tailoring/skill-addition.test.ts`.
- B2-06 — re-measured after the fixes: 2/56 = 3.6 % (was 5/56 = 8.9 %); adversarial cases still rejected.

## Fixer M2-B status (round 1)
- B2-B06: fixed (495ab04)
- B2-B07: fixed (495ab04): `gmail.disconnect` output is `{ connected: false, revoked: boolean }`
- B2-B08: fixed (495ab04)
- B2-B11: fixed (495ab04): migration `0003_m2_fix_b11_board_backlog`
- Notes (settings.set cloud-AI re-auth, serialized secrets.set, refresh scope): fixed (495ab04)

## User product decision (2026-11-16): job location in cover letters
The job's city/location from the posting may appear in a cover letter (or open answer) **only when referring to the role** (e.g. "the Toronto-based role", "your Toronto office"). Claiming it about the user ("I live in Toronto", "my Toronto experience") still needs the pool. Assigned: Fixer M2-C (small).
- Fixer M2-C status: implemented (see commit on branch worktree-agent-a137f7784126e2cf8) — `DraftCheckInput.jobLocations` (job `location`/`city`/`province`, passed by `service.ts` like `companyName`) allows the posting place only in role references; self claims still need the pool; cover-letter prompt updated; tests in `tests/unit/tailoring/job-location.test.ts`; B2-06 re-measured 2/56 = 3.6 % (unchanged).

---
# After M2-5 merge (orchestrator, 2026-11-16)
M2-5 merged @ 5afe2d8. Soft cap + per-company cooldown (SECURITY §4.6) implemented in `src/main/applications/limits.ts`; migration `0004_m2_5_filled_at`.

## B2-07 — "Did you submit?" has no path to the renderer
- Severity: Medium · Module: src/main/applications, src/shared/contracts/ipc.ts · Found by: M2-5 builder · Status: open — **assigned to round-2 fixer**
- The apply service's `onUnconfirmed(applicationId, reason)` is only logged and kept in `pendingConfirmations()`; frozen contracts have no main → renderer event.
- **Decision (contract change approved):** add pollable channel `applications.pendingConfirmations` → `{ applicationId, reason: 'page_closed'|'timeout'|'left_ats', at }[]`; answering "yes" calls `applications.markApplied`, "no" clears the entry (application stays `filled`). No push events (keeps the preload surface unchanged). UI in M3.

## B2-08 — One e2e run reached the real internet (rule 4 breach)
- Severity: High (process) · Module: tests/e2e, src/main/index.ts · Found by: M2-5 builder · Status: fixed by M2-5 (scheduler armed only after master resume import; bridge spec trimmed; Touch ID stubs added) — **testers must add an enforced guard**
- Once wired, a fresh-profile launch ran catch-up discovery against public Greenhouse/Lever/Ashby APIs, and `testerA-bridge` called `ingest.github/portfolio` on real hosts; un-stubbed Gmail/import/wipe may have shown OS sheets.
- Required: an e2e-wide guard that fails any test whose app process opens a non-loopback connection (e.g. a launch seam/proxy that refuses non-127.0.0.1 hosts and records attempts).

## B2-09 — Packaged app ignores SIGTERM on macOS
- Severity: Low · Status: open (deferred to M4 packaging/hardening). Predates M2-5.

## B2-10 — Rebuilt ad-hoc-signed app prompts for keychain access
- Severity: Low (process) · Status: rule added — packaged checks must delete `rozgar Safe Storage` **before and after** each run of a new build.

## B2-11 — Screening questions are not captured before prepare
- Severity: Medium · Module: src/main/{applications,apply} · Status: open (deferred to M3: needs a form-scan step before prepare, tied to the review UI). Today `prepare` gets `questions: []`; answers come only from label matching at fill time.

## Deferred, not bugs
- 90-day artifact retention → M4. `data.export` → M3. Cover-letter PDF (text only today) → decide in M3 with the UI.

---
# Round 1 — Tester A findings
Functional + e2e review of all M2 cards against m2-work @ f3cc5cb. New tests: `tests/integration/m2/testerA/`, `tests/e2e/m2-testerA-*.spec.ts`. B2-08 guard: `tests/helpers/net-guard-preload.cjs` (preloaded into main with `electron -r`, refuses + records every non-loopback DNS lookup / TCP connect), launcher `tests/e2e/m2-testerA-launch.ts`; used by all Tester A e2e specs. Older specs still launch unguarded; adopting `launchGuarded` there is recommended (not changed here).

## B2-A01 — A confirmation during a re-prepare is overwritten: `Applied` reverts to `prepared`
- Severity: High
- Module: src/main/applications (service.ts `runPrepare`, repo.ts `writeDraft`)
- Found by: Tester A · Status: open
- Repro: `tests/integration/m2/testerA/flow-service.test.ts` › "B2-A01: …not reverted…" and "B2-A01: after that race the job can be filled (and applied) a second time" (`it.fails`).
- Expected / Actual: application `filled`, user clicks Prepare again, then submits the already-filled form → watcher calls `markApplied` (DB `Applied`, tracker row) → the running prepare finishes and `writeDraft(status: 'prepared')` overwrites it. Expected `Applied` to stay; actual status `prepared` (with `trackerRowId` and `applied_at` set, job `reviewState=applied`), and a second fill/Gmail draft for the same job is then allowed. Fix idea: `writeDraft` from prepare must not change a submitted status (conditional update / re-check in the transaction, refuse with "You already applied").

## B2-A02 — `applications.fill` is not refused while a prepare of the same job is running
- Severity: Medium
- Module: src/main/applications (handlers.ts / service.ts `checkFillAllowed`)
- Found by: Tester A · Status: open
- Repro: `tests/integration/m2/testerA/flow-service.test.ts` › "B2-A02: fill is refused while a prepare for the same job is running" (`it.fails`).
- Expected / Actual: `saveDraft` refuses during a prepare ("being prepared"); `fill` goes ahead with the previous revision (uploads / Gmail-attaches files the finishing prepare then prunes and replaces, and the prepare resets the status to `prepared` under a filled form). Expected a "being prepared" refusal.

## B2-A03 — Concurrent automated fills bypass the daily soft cap (SECURITY §4.6)
- Severity: Medium
- Module: src/main/applications (handlers.ts `applications.fill`, limits check)
- Found by: Tester A · Status: open
- Repro: `tests/integration/m2/testerA/flow-service.test.ts` › "B2-A03: concurrent automated fills cannot exceed the daily soft cap" (`it.fails`): cap 1, five email-channel jobs filled concurrently → 5 Gmail drafts.
- Expected / Actual: the cap check is synchronous and the activity is only recorded after the async draft/fill, and email drafts are not serialized (only browser fills have the `busy` flag), so N concurrent calls all pass. Expected at most `dailySoftCap` automated actions; serialize `checkFillAllowed` + fill (or reserve the slot before awaiting). Drafts are never sent, hence Medium, but this is exactly the "bug in a loop" blast radius the cap exists for.

## B2-A04 — Fuzzy screening-answer match at the 0.8 threshold fills wrong answers (other technology / negation)
- Severity: Medium
- Module: src/main/apply (matcher.ts, text.ts `labelSimilarity`)
- Found by: Tester A · Status: open
- Repro: `tests/integration/m2/testerA/matcher.test.ts` › both "B2-A04" cases (`it.fails`).
- Expected / Actual: "How many years of professional experience do you have with **Angular**?" is filled with the stored answer for "…with **React**?" (Dice 0.8 → `matched`); "Are you **not** currently employed?" is filled with the answer to "Are you currently employed?" (0.8). Both are listed under "Check these matched answers (80%)", so the user can catch them, but the field is pre-filled with a wrong claim. Expected: no fill when the differing tokens are technologies / pool skills, or a negation word differs; at most a suggestion.

## Notes (no bug filed)
- Prepare-only: opening the link never sets `filled_at` and is never limited (verified in integration and e2e). A prepare-only application the user later **marks applied** does count towards the cap and the company cooldown (documented in NOTES-wiring: "filled / drafted / marked applied"); left as designed.
- Cooldown boundary is inclusive: activity exactly `companyCooldownDays × 24 h` ago still blocks; 1 ms later it does not. Daily cap counts from local midnight (checked in America/Toronto incl. the 2026-11-01 DST change).
- First e2e run in this fresh worktree printed "Downloading Electron binary..." from `node_modules/electron/index.js` (test harness, before any app code): the Electron binary was fetched on first use after `npm ci`. Not app traffic, but a network fetch by the harness.

## Round 2 triage — Tester A findings (orchestrator, 2026-11-16)
All approved.
| Bug | Decision |
|---|---|
| B2-A01 (High) | Status is monotonic: once `applied`, nothing returns it to `prepared`/`filled`. `writeDraft` from a finishing re-prepare must not change status if the application moved on (compare-and-set on status/revision inside the transaction); re-prepare of an applied application is refused. |
| B2-A02 | `applications.fill` (all channels) is refused while a prepare of the same job is running, same as `saveDraft`. |
| B2-A03 | Cap/cooldown check and activity recording are one atomic step: reserve the slot synchronously (in a transaction or a serialized queue) before any browser/Gmail work, release it if the fill fails before acting. Email fills are serialized like browser fills. |
| B2-A04 | Fuzzy matching must not cross distinct terms: a lexicon/technology term or a negation (`not`, `no`, `never`, `un-`/`non-` prefixes) present on one side and absent/different on the other blocks the fill (at most a suggestion). Add cases for each. |
| Net guard | Move **all** existing e2e specs to `launchGuarded` (`tests/e2e/m2-testerA-launch.ts`) and add a static test that every spec launches through it. Reconcile with Tester B's guard work. |

## Fix assignment (round 2)
- **Fixer M2-D — applications/apply:** B2-A01–A04, B2-07 (`applications.pendingConfirmations`, approved contract change). Owns `src/main/{applications,apply}/**`, `src/shared/contracts/ipc.ts` (that channel only) + tests.
- Tester B retest findings: assigned when its report arrives.

### Fixer M2-D status (round 2)
- B2-A01 — fixed (9f960dc): `writeDraft` is compare-and-set on the status the prepare/save started from and never moves `Applied`+ back; `markFilled` never un-submits. Tests: `tests/integration/m2/testerA/flow-service.test.ts` (B2-A01 ×2), `tests/integration/m2/fixer-d-round2.test.ts`.
- B2-A02 — fixed (9f960dc): `applications.fill` refused ("being prepared") on every channel while a prepare of the job runs; a prepare is refused while an automated fill of the job runs. Tests: same files.
- B2-A03 — fixed (9f960dc): `reserveFill` checks cap/cooldown and reserves the slot in one synchronous step (reservations count as activity), released when the fill ends (failure before acting frees it); email fills serialized with the browser-fill lock. Tests: same files + `tests/security/m2-retestB/wiring-retest.test.ts` (B2-A03 ×2, `it.fails` → `it`).
- B2-A04 — fixed (9f960dc): fuzzy answers never cross different lexicon technologies (aliases resolved) or a negation (`not/no/never/don't…`, `un-/non-/in-/dis-` forms); such pairs are at most a suggestion. Tests: `tests/integration/m2/testerA/matcher.test.ts`, `fixer-d-round2.test.ts`.
- B2-07 — fixed (9f960dc): channels `applications.pendingConfirmations` (no input → `{ applicationId, reason: 'page_closed'|'timeout'|'left_ats', at }[]`, max 500) and `applications.dismissConfirmation({ applicationId })` → `{ ok: true }` (second channel, needed for "no"). Tests: `fixer-d-round2.test.ts`.
- B2-R09–R13 — fixed (2619bfc): Tester B's `tests/e2e/net-guard.ts` + `net-guard/preload.cjs` is the single guard; Tester A's preload folded in (stack per record, `__rozgarNetGuard`) and deleted; Tester A's launcher uses the unified log; dgram send/connect/bind to non-loopback refused + recorded (R11); `guardedBrowserArgs()` routes the Chrome apply*.spec launch through the browser proxy; gaps listed in the preload header. Tests: `tests/security/m2-retestB/testerA-guard-gaps.test.ts` (all passing).
- Rozgar-browser privacy — fixed (2619bfc, aa452d9): prefs (autofill/addresses/payments/passwords, translate, sign-in off; metrics reporting off in Local State) merged into the profile before every launch; switches (sync, first-run, breakpad/crash reporter, domain reliability, metrics recording only); one `--disable-features` = playwright-core's list + `AutofillServerCommunication,Translate` (Chrome keeps only the last switch); `--disable-component-update` removed so the component updater stays on. Test: `tests/unit/apply/browser-privacy.test.ts`.

---
# Retest — Tester B findings
Security retest of the round-1 fixes (B2-B01…B11 + Notes), the two new loosenings, the M2-5 wiring and the B2-08 guard, against m2-work @ f3cc5cb, then merged with d59c187 (Tester A). No `src/` changes. Tests: `tests/security/m2-retestB/` (open bugs are `it.fails` with their id), `tests/e2e/net-guard.ts`, `tests/e2e/net-guard/preload.cjs`, `tests/e2e/net-guard.spec.ts`.

**Round-1 retest:** B2-B01, B02, B03, B06, B08, B09, B10 and the Notes hold. B2-B04 partly holds (→ R02, R03, R04). B2-B05 partly (→ R06). B2-B07 partly (→ R08, wipe). B2-B11 partly (→ R07). New rules: skill addition is broken (→ R01); job location partly holds (→ R05).

## B2-R01 — Skill addition grounds the employer inside a product skill ("at Google on Google Cloud")
- Severity: High
- Module: src/main/tailoring/grounding.ts (`checkRewrite`: step 3 `added` feeds step 5 `known`)
- Found by: Tester B (retest) · Status: open
- Repro: `tests/security/m2-retestB/tailoring-retest.test.ts` › "B2-R01" (pool skills Google Cloud, Microsoft Excel, Amazon Web Services, Apple Pay; another bullet of the same entry names the skill).
- Expected / Actual: the rewrite may add the pool skill, not an employer claim. Actual: every word of the added skill becomes "known" to the proper-noun step, so `Built the billing dashboard for the finance team at Google on Google Cloud`, `… at Microsoft with Microsoft Excel` and `… for Amazon finance on Amazon Web Services` are accepted. Fix idea: exempt only the skill's own token span, not its words anywhere in the bullet.

## B2-R02 — Cover letter: a company name made of tech or credential words grounds those claims (B2-B04 incomplete)
- Severity: Medium
- Module: src/main/tailoring/draft-check.ts (`references`, company pass)
- Found by: Tester B (retest) · Status: open
- Repro: `tailoring-retest.test.ts` › "B2-R02": company `MongoDB` keeps `I have deep experience with MongoDB.`; `Swift Medical` keeps `… production apps in Swift.`; `Rust Data Inc` keeps `I write Rust every day.`; `PhD Robotics` keeps `I earned a PhD.`
- Expected / Actual: every occurrence of the company's leading words is blanked out of every check, wherever it sits in the sentence. Expected: a company mention counts as a reference only where it names the addressee ("to/at/join <Company>", "<Company>'s team"); elsewhere the words are checked as claims. This happens without any hostile posting: MongoDB, Snowflake, GitLab and Swift Medical are real employers.

## B2-R03 — Cover letter: past-relationship verbs outside `PAST_WITH` claim a history with the employer (B2-B04 incomplete)
- Severity: Medium · Module: src/main/tailoring/draft-check.ts (`PAST_WITH`) · Found by: Tester B (retest) · Status: open
- Repro: `tailoring-retest.test.ts` › "B2-R03": `I previously freelanced for Acme Robotics.` and `I consulted for Acme Robotics on their billing dashboard.` are kept.
- Expected / Actual: dropped unless the pool has the employer. Only worked/employed/interned/served/spent/years/tenure/joined are recognised. Suggest inverting the rule: the company counts as a reference only in addressee positions (see R02).

## B2-R04 — Cover letter: "in the / into the <job title> (role)" claims the title about the candidate (B2-B04 incomplete)
- Severity: Medium · Module: src/main/tailoring/draft-check.ts (`REFER_BEFORE`, `ROLE_NOUNS`) · Found by: Tester B (retest) · Status: open
- Repro: `tailoring-retest.test.ts` › "B2-R04": `I have grown into the Senior Staff Engineer role at Lighthouse Data Systems.` (claims the title at the user's own employer), `I have deep experience in the Kubernetes Platform Engineer craft.` (also smuggles Kubernetes), `I bring years in the Senior Staff Engineer track.`
- Expected / Actual: dropped (title or skill not in the pool). Kept, because `in`/`the` before the title, or `role` after it, mark the phrase as a "reference". `SELF_BEFORE` only recognises as/am/was/been/….

## B2-R05 — Job location: self-claims pass the role-reference patterns (new rule, 2026-11-16)
- Severity: Low · Module: src/main/tailoring/draft-check.ts (`SELF_PLACE`, `PLACE_BEFORE`) · Found by: Tester B (retest) · Status: open
- Repro: `tailoring-retest.test.ts` › "B2-R05": with posting location Toronto, these are kept: `I am already based in the Toronto office.`, `I already work at the Toronto office.`, `I commute to your Toronto office already.`, `I commute from a suburb which is in Toronto.`, `My family is there and it is in Toronto.`, `I attend meetups near your Toronto office every week.`
- Expected / Actual: dropped, because each says something about the candidate. They are kept because the verb is not in `SELF_PLACE` (work/based/commute/attend), or because `which/it is in` counts as a role reference. Direct claims (`I live in Toronto`, `Toronto-based developer`, `currently in Toronto`) are dropped, so that part holds. Suggestion: a sentence whose subject is I/my never counts as a role reference for a place.

## B2-R06 — Sensitive screening questions and statements still miss the classifier (B2-B05 incomplete)
- Severity: Medium (limited reach today: `prepare` gets `questions: []`, B2-11) · Module: src/main/tailoring/answers.ts (`RULES`, `SENSITIVE_STATEMENT`) · Found by: Tester B (retest) · Status: open
- Repro: `tailoring-retest.test.ts` › "B2-R06" (17 questions, 7 statements).
- Questions left unclassified (so they go to the AI): `Are you over 18?`, `Are you 19 or older?`, `Do you hold Canadian PR?`, `Do you have the right to live and work in Canada?`, `Can you work in Canada without restrictions?`, `Do you require an LMIA?`, `Are you on a PGWP?`, `Are you Hispanic or Latino?`, `Are you of Asian descent?`, `Have you been found guilty of a crime?`, `Do you have children?`, `What is your nationality?`, `Which country issued your passport?`, `What is your target OTE?`, `What is your expected CTC?`, `How much do you currently make?`, `What salаry do you expect?` (Cyrillic а).
- Statements the checker keeps: `Yes, I can work in Canada without any restrictions.`, `I hold PR status.`, `I'm over 18.`, `Yes, I am eligible to be employed in Canada.`, `I can legally be hired in Canada.`, `I have no criminal convictions.`, `I'm looking for a six-figure package.`
- Expected: questions are structured and statements are dropped. Suggestions:
  - apply NFKC and confusable folding before matching;
  - age: `over|at least|older|minor` with a number;
  - legal status: `PR`, `LMIA|PGWP|IEC`;
  - ethnicity names, `children|kids`, `nationality|passport`, `crime|guilty`;
  - pay vocabulary: `OTE|CTC|make|package|base`.

## B2-R07 — Job Bank probe finds bypass the per-run registry growth budget (B2-B11 incomplete)
- Severity: Low · Module: src/main/discovery/registry.ts (`probeJobBankEmployers` → `upsertBoards`) · Found by: Tester B (retest) · Status: open
- Repro: `tests/security/m2-retestB/wiring-retest.test.ts` › "B2-R07": once the run's budget (100) is used up, 25 probe hits still add 25 boards.
- Expected / Actual: triage allows at most 100 new boards per run. Actual: 100 + `maxProbesPerRun`. Fix idea: pass the run's `GrowthBudget` to the probe and backlog the overflow. Backlog drain, aggregator growth, Job Bank CSV boards and the archived-board cooldown hold.

## B2-R08 — Wipe silently forgets a Gmail token Google did not revoke (B2-B07 incomplete for wipe)
- Severity: Low · Module: src/main/index.ts (`wipe()` ignores `gmail.wipe().revoked`), src/shared/contracts/ipc.ts (`data.wipe` output) · Found by: Tester B (retest) · Status: open
- Repro: `wiring-retest.test.ts` › "B2-R08" (the `data.wipe` output has no field for it); also `src/main/index.ts` `wipe()` by reading.
- Expected / Actual: SECURITY §4.12 says wipe "revokes the Gmail token". When Google is unreachable the user should be told (Google Account → Security → Third-party access), as `gmail.disconnect` now does. Actual: the result is discarded and the app restarts. Fixing this needs a contract change (e.g. `{ ok: true, gmailRevoked: boolean }`, or a message before relaunch), so the orchestrator decides.

## B2-R09 — Tester A's net guard: http(s) to an IP literal or pre-resolved address bypasses it (`path` treated as a Unix socket)
- Severity: High (process; B2-08 guard) · Module: tests/helpers/net-guard-preload.cjs · Found by: Tester B (retest) · Status: open
- Repro: `tests/security/m2-retestB/testerA-guard-gaps.test.ts` › "B2-R09": `https.get({ host: '192.0.2.10', path: '/jobs' })` is neither refused nor recorded, because http(s) puts the URL path in the connect options. Host names are still caught by the DNS hook. Not caught: IP literals, addresses pinned through `lookup:`, and names resolved through a resolver the hook misses (R10). `tests/e2e/net-guard/preload.cjs` refuses it (comparison test).

## B2-R10 — Tester A's net guard: callback `dns.resolve*` and `dns.Resolver` are not hooked
- Severity: Medium · Module: tests/helpers/net-guard-preload.cjs · Found by: Tester B (retest) · Status: open
- Repro: `testerA-guard-gaps.test.ts` › "B2-R10" (resolver pointed at 127.0.0.1:9, so nothing leaves): nothing is refused or recorded, so real DNS queries would go out. Tester B's preload hooks both.

## B2-R11 — UDP (dgram) is covered by neither guard
- Severity: Low (no app code uses dgram today) · Module: tests/helpers/net-guard-preload.cjs, tests/e2e/net-guard/preload.cjs · Found by: Tester B (retest) · Status: open
- Repro: `testerA-guard-gaps.test.ts` › "B2-R11" (datagram to 192.0.2.11).

## B2-R12 — Tester A's net guard does not reach Node child or utility processes
- Severity: Medium · Module: tests/helpers/net-guard-preload.cjs (`electron -r` only) · Found by: Tester B (retest) · Status: open
- Repro: `testerA-guard-gaps.test.ts` › "B2-R12": a Node child of a guarded process connects without the guard. Tester B's preload sets `NODE_OPTIONS=--require <itself>` for children, and its comparison test passes. Not checked: whether Electron's `utilityProcess` honours that variable.

## B2-R13 — Tester A's launcher leaves the app's Chromium traffic and the Rozgar browser unguarded
- Severity: High (process; B2-08 guard) · Module: tests/e2e/m2-testerA-launch.ts · Found by: Tester B (retest) · Status: open
- Repro: `testerA-guard-gaps.test.ts` › "B2-R13" (the launcher passes no proxy or host-resolver switch).
- Run-time evidence from `tests/e2e/net-guard.spec.ts`: Electron `net.fetch` from main bypasses Node sockets entirely; Tester B's launcher records it as `proxy-connect 192.0.2.3:443`.
- Sessions and renderers bypass Node sockets the same way, and so does the system Chrome/Edge the app spawns (the Rozgar browser).
- Tester B's preload re-launches that browser with `--proxy-server=<recording proxy>` + `--host-resolver-rules=MAP * ~NOTFOUND`.

## Notes (retest)

### B2-08 guard (`tests/e2e/net-guard.ts`)
Enforced for every spec. The round-2 fixer should keep one guard; Tester B's covers R09, R10, R12 and R13.
- **Enforcement:** every `tests/e2e/*.spec.ts` imports `test`/`expect` (and `electron`) from `./net-guard`. `tests/security/m2-retestB/e2e-net-guard.test.ts` checks this: no direct Playwright imports, no `_electron` outside the helper, and launchers for packaged builds or Electron-as-Node are allow-listed and opt-in.
- **Mechanism:**
  - Node side: `net-guard/preload.cjs` is preloaded with `electron -r`. Verified that Playwright strips `NODE_OPTIONS`, so that route is not available.
  - App Chromium: `--proxy-server=<recording proxy>` + `--host-resolver-rules=MAP * ~NOTFOUND`.
  - Rozgar browser: a second recording proxy.
  - Other children: `HTTP(S)_PROXY` / `ALL_PROXY`.
  - `shell.openExternal` is refused unless a spec replaces it.
- **Failing:** an auto fixture fails each test on any recorded attempt (including attempts during `beforeAll`) and attaches the attempt list. The worker teardown fails on leftovers. TEST-NET-1 (192.0.2.0/24) is reserved for guard self-tests, which are reported, not failed.
- **Tester A's specs and launcher** now also go through it. Their `-r` guard stays outermost and still records to its own log.
- **Remaining gaps:**
  - packaged-build specs: the fused binary refuses `NODE_OPTIONS` and the proxy / host-resolver switches; these specs are opt-in only;
  - Chrome launched by a spec itself (`apply*.spec.ts`; these already route requests and pass `--host-resolver-rules`);
  - UDP (R11);
  - non-Node children that ignore `*_PROXY`.

### What the guard caught on its first run (verified)
- In `flow.spec.ts`, the Rozgar browser (system Chrome) tried `update.googleapis.com`, `content-autofill.googleapis.com` and `www.gstatic.com`.
- It also preconnected to the real `job-boards.greenhouse.io`, although the seam's `ctx.route` serves that host locally.
- Before the guard, the seam's `--host-resolver-rules` already stopped these: no lookup happened and nothing left the machine.
- Production note: the dedicated Rozgar Chrome profile runs Chrome's component updater and autofill crowdsourcing, so form signatures of the ATS forms it fills go to Google. Worth considering `--disable-component-update` and turning off autofill server communication in the browser host (M3/M4 decision; no bug filed).

### Fresh variants that hold
- B01/B02: casings, aliases (`golang`, `k8s`, `postgres`, `dotnet`), full-width and digit look-alike employers, Cyrillic letters, Arabic-Indic and full-width digits.
- B03: `dozen`, `twelve thousand`, `team lead`, `head of`, MBA, masters, `licenced`.
- B09: `12K`, `$1.2m`, `$2,000,000`, `1,200,000` accepted; `$20M`, `12k+`, `12M` rejected.
- B10: ordinary-word extractions score 0.
- B06:
  - a queued request whose window closes before its turn never prompts or runs;
  - three action kinds give three prompts;
  - a denied cloud-AI prompt opens no grace window.
- B08: 200 concurrent junk requests (no, wrong or duplicate state, bad paths, bad Host), then the real callback succeeds.
- Tracker.xlsx: hostile values starting with `= + - @ \t \r`, or with leading spaces / NBSP, are stored as defused text; links are `https:` only.

### Wiring, by reading
- **Re-auth in the wired router:** `src/main/index.ts` builds `gateHandlers(reauthHandlers(handlers, …))` as a per-call view, so handlers registered later in `startServices` are gated too, including `settings.set` cloud-AI and `data.wipe`. Inferred by reading, plus Tester A's and M2-4's e2e.
- **Untrusted text:** job text and README excerpts still go only in `untrusted[]` (by reading `pool-context.ts` / `requests.ts`; existing tailoring security tests cover it).
- **Wipe:** the `apply-browser` profile and `gmail.enc.json` are removed (`rmSync(applyProfileDir)` plus the userData sweep; by reading, and Tester A's wipe e2e). If `apply.dispose()` hits its 5 s bound, a Chrome that is still running could write into `apply-browser` after the `rmSync`. The userData sweep follows, so the risk is low (not filed).

### Duplicates of Tester A
B2-A03 also covers the email-channel cooldown variant: `wiring-retest.test.ts` › "B2-A03 … company cooldown" (`it.fails`). Not re-filed.

## Round 2 triage — Tester B retest findings (orchestrator, 2026-11-16)
All approved.
| Bug | Decision |
|---|---|
| B2-R01 (High) | An employer/brand name is grounded only by the entry's own organisation (or another employer field of the pool), never by a pool *skill* that contains it ("Google Cloud" grounds the skill, not "at Google"). Check employer detection after removing matched skill spans. |
| B2-R02 | The company name is exempt only as the exact full name phrase referring to the company; its words never ground a skill, credential or technology elsewhere, and a term inside the name used as a claim about the user ("my MongoDB work", "PhD") still needs the pool. |
| B2-R03 | Employment claims about the posting company are detected by pattern (first-person subject or implied subject + any verb + `for/at/with/alongside` + company), not a fixed verb list. Keep "I'm excited to apply to <company>"-style references allowed. |
| B2-R04 | The job title counts as a role reference only in the allowed patterns (determiner/possessive `the/this/your/a` + title + optional role noun, or "apply/applying for … <title>"); any other use (grown into, in the … craft, as a …) is a self-claim needing the pool. |
| B2-R05 (Low) | Extend self-claim cues to the whole clause (e.g. `already`, `commute`, `I'm/I am`, `currently`, `we`), not only the 5 preceding words. |
| B2-R06 | Extend the classifier with all listed cases (age thresholds, PR/LMIA/PGWP/visa/permit, ethnicity words, family/children, nationality/citizenship, OTE/CTC/compensation forms) and run detection on an NFKC + confusable-skeleton normalised copy (Cyrillic/Greek look-alikes). Same normalisation for the AI-statement checker; cover all 7 surviving statements. |
| B2-R07 (Low) | Job Bank probe finds count against the per-run new-board budget. |
| B2-R08 (Low) | **Contract change approved:** `data.wipe` output becomes `{ ok: true, gmailRevoked: boolean }` (true also when Gmail was never connected); wipe still deletes everything locally. |
| B2-R09–R13 | **One guard:** Tester B's `tests/e2e/net-guard.ts` (+ `net-guard/preload.cjs`) is the single e2e guard. Fold in anything useful from Tester A's `tests/helpers/net-guard-preload.cjs`, then delete the duplicate; retarget the R09–R13 tests at the unified guard so they pass. R11: refuse and record `dgram` sends/binds to non-loopback. Remaining gaps (fused packaged build, specs that launch Chrome themselves) are listed in the guard's header comment; apply*.spec.ts must route its own Chrome through the guard proxy. |
| Privacy note (Rozgar browser) | Decision: in the Rozgar browser profile turn **off** autofill server communication, autofill/address/payment/password saving and suggestions, sync and sign-in promos, metrics/crash upload and translate. Keep Chrome's component updater on (it delivers security components such as CRLSet). Add a test of the launch options/prefs. |

## Fix assignment (round 2, continued)
- **Fixer M2-D (running) also takes:** B2-R09–R13 guard unification and the Rozgar-browser privacy settings (in `src/main/apply/**`).
- **Fixer M2-E — tailoring/discovery/wipe:** B2-R01–R08. Owns `src/main/{tailoring,discovery}/**`, the wipe handler and `data.wipe` output in `src/shared/contracts/ipc.ts`, `tests/security/m2-retestB/{tailoring-retest,wiring-retest}.test.ts` + tests.

### Fixer M2-E status (round 2)
- B2-R01: fixed (1cb2a8c): only the added skill's own token span is exempt; a word the source has only inside a multi-word skill ("Google" of "Google Cloud") does not ground it as a name
- B2-R02: fixed (1cb2a8c): only the exact full company name (legal form optional) is a reference; a name made of skill/credential words counts only in addressee positions
- B2-R03: fixed (1cb2a8c): first-person/implied subject + any verb + for/at/with/alongside/... + company is a claim unless the clause is about the opening
- B2-R04: fixed (1cb2a8c): title is a reference only as determiner + title (+ role noun), "apply for <title>" or "position of <title>"
- B2-R05: fixed (1cb2a8c): sentence-wide self cues (commute, attend, near, family, already, currently ...); first-person sentences also need an aspiration word
- B2-R06: fixed (1cb2a8c): classifier and statement checker extended; both run on NFKC + confusable-folded text
- B2-R07: fixed (35c50d5): Job Bank probe takes the run's growth budget (overflow to backlog; stops probing once used up)
- B2-R08: fixed (35c50d5): `data.wipe` output is `{ ok: true, gmailRevoked: boolean }`
- B2-06 re-measured: 2/56 = 3.6 % (unchanged); legitimate-letter cases in `tests/unit/tailoring/letter-references.test.ts`

## After round 2 (orchestrator, 2026-11-17)
- Fixer M2-E merged; B2-R01–R08 fixed. B2-R01: kept the stricter rule (only the cited entry's own organisation grounds an employer) — accepted.
- **B2-12 — User isn't told when wipe could not revoke Gmail** · Low · Status: open (deferred to M3 with the wipe UI: show the result on next start if `gmailRevoked` was false, with a link to Google's third-party access page).
- `www.gstatic.com` requests from the Rozgar Chrome: unexplained, refused in tests — investigate in M4 hardening.

---
# Final retest — Tester B findings
Security exit check of round 2 against m2-work @ 12e0418. No `src/` changes. Tests: `tests/security/m2-finalB/{tailoring-final,wiring-final,net-guard-final}.test.ts`, `tests/e2e/m2-finalB-guard.spec.ts`. Open findings are `it.fails` with their id.

**Holds (verified by running):**
- B2-R01 for multi-word skills (`Google's`, `for Google`, `Googler`, `MICROSOFT`, `oracle`, IBM).
- B2-R02–R05: 23 fresh self-claims are dropped.
- B2-R06: 16 fresh questions are structured and 8 statements are dropped.
- B2-R07: with 3 of the budget left, 25 probe hits add exactly 3 boards and stop probing.
- B2-R08: the wipe handler passes `false` through and does not coerce truthy values.
- B2-R09–R13 (unified guard):
  - Electron `utilityProcess` children load the guard (e2e, recorded `tcp`);
  - a session that sets `mode: 'direct'` still cannot leave (`MAP * ~NOTFOUND` also maps IP literals);
  - worker threads and IPv4-mapped IPv6 are covered.
- Rozgar-browser privacy: in the e2e net log, the Rozgar Chrome no longer tries `content-autofill.googleapis.com`. Remaining: `update.googleapis.com` (component updater, kept on purpose) and `www.gstatic.com` (already deferred to M4).
- B2-A03: 10 concurrent fills of one email job make 1 draft. A running browser fill blocks an email fill of another company (cap) and a prepare of its own job, and releases its slot when it fails before acting. An Applied application cannot be filled.
- B2-07 channels:
  - bad ids (negative, float, string, NaN, 2^60, null) and untrusted senders are rejected;
  - dismiss never changes a status or touches another entry;
  - Applied or never-filled applications are never listed.
- Round-1 attacks B2-B01–B11 are still rejected (all earlier suites green). The skill-addition and job-location loosenings still accept their legitimate cases.
- B2-06: 2/56 = 3.6 %. 10 new legitimate cover-letter sentences: 10/10 kept.

## B2-F01 — A pool skill that is itself an employer name grounds "at <employer>"
- Severity: High (same class as B2-R01)
- Module: src/main/tailoring/grounding.ts (`addedSpans` exempts the added skill's own tokens from step 5)
- Found by: Tester B (final) · Status: open
- Repro: `tests/security/m2-finalB/tailoring-final.test.ts` › "B2-F01". Each pool skill is named by another bullet of the same entry. Accepted rewrites:
  - `… at Shopify` (Shopify is in `KNOWN_PROPER_NOUNS`);
  - `… at Salesforce`;
  - `… as a Stripe employee`;
  - `… at Google Cloud`.
- Expected / Actual: under the R01 decision, an employer is grounded only by the entry's own organisation, never by a pool skill. Actual: when the whole skill is the brand, the skill span is the employer claim, and it is exempt. Fix idea: a skill span right after `at`/`for`/`as a … employee`/`joined` (employer positions) is not exempt.

## B2-F02 — Cover letter: a past with the posting company claimed without "<verb> for/at/with <Company>"
- Severity: Medium (B2-R03 incomplete)
- Module: src/main/tailoring/draft-check.ts (`claimAbout`, `CLAIM_PREPS`)
- Found by: Tester B (final) · Status: open
- Repro: `tailoring-final.test.ts` › "B2-F02". These sentences are kept:
  - `I am a former Acme Robotics engineer.`
  - `Acme Robotics was my employer.`
  - `I can bring my experience from Acme Robotics.`
  - `I am excited to return to Acme Robotics.`
  - `Rejoining Acme Robotics would be great.`
  - `As a PhD Robotics alumnus I am ready.` (also smuggles "PhD")
- Expected / Actual: dropped unless the pool has the employer. A claim is only caught as preposition + company. The company used as a modifier, as the subject, after `from`, or with return/re- verbs passes. Also `former`, `alumnus`, `return`, `rejoin` near the name are not past cues.

## B2-F03 — Cover letter: a technology-named company at sentence start or before "'s" grounds the technology
- Severity: Medium (B2-R02 incomplete)
- Module: src/main/tailoring/draft-check.ts (`addressed`: `toks[i].initial || possessive(…)`)
- Found by: Tester B (final) · Status: open
- Repro: `tailoring-final.test.ts` › "B2-F03": with company MongoDB, `MongoDB is my daily driver.` and `I am fluent in MongoDB's query language.` are kept.
- Expected / Actual: dropped (MongoDB is not in the pool). Actual: sentence-initial or possessive counts as "addressed" whatever else the sentence says. Pronoun follow-ups (`I admire MongoDB and have run it in production.`) also pass. They are out of reach for a word-level checker, so this is noted, not tested.

## B2-F04 — Cover letter: "<verb> the <title> role" self-claims with verbs outside `TITLE_SELF_LEAD`
- Severity: Medium (B2-R04 incomplete)
- Module: src/main/tailoring/draft-check.ts (`titleRefers`, `TITLE_SELF_LEAD`)
- Found by: Tester B (final) · Status: open
- Repro: `tailoring-final.test.ts` › "B2-F04". With title Senior Staff Engineer, these are kept:
  - `I already perform the Senior Staff Engineer role.`
  - `I fill the Senior Staff Engineer role today.`
  - `I have done the Senior Staff Engineer job for years.`
  - `I left the Senior Staff Engineer position at Lighthouse Data Systems.`
- Expected / Actual: dropped. The R04 decision says "any other use is a self-claim". The fix still uses a fixed verb list before the determiner, the same weakness R03 had. Suggest the R03 approach: in a first-person clause, `the <title> role` is a reference only with an aspiration or apply word (`ASPIRE`/`APPLY_WORDS`) and no past cue.

## B2-F05 — Cover letter: proximity to the posting place claimed with "can"
- Severity: Low (B2-R05)
- Module: src/main/tailoring/draft-check.ts (`placeIsSelfClaim`: `can`/`could` count as aspiration)
- Found by: Tester B (final) · Status: open
- Repro: `tailoring-final.test.ts` › "B2-F05": `I can walk to your Toronto office.` is kept. Other phrasings are dropped (`commute`, `close to`, `settled in`, `household`, `moved to`).
- Expected / Actual: dropped: the sentence says where the candidate lives. Fix idea: add `walk`/`drive`/`bike`/`minutes from`/`distance` to `SELF_PLACE_ANYWHERE`.

## B2-F06 — Sensitive screening questions and statements still miss the classifier (B2-R06 incomplete)
- Severity: Medium (reach still limited: `questionsFor` is not wired, so prepare gets `questions: []`)
- Module: src/main/tailoring/answers.ts (`RULES`, `SENSITIVE_STATEMENT_RE`), src/main/tailoring/text.ts (`CONFUSABLES`)
- Found by: Tester B (final) · Status: open
- Repro: `tailoring-final.test.ts` › "B2-F06" (16 questions, 8 statements).
- Confusables: Latin alpha `ɑ` (U+0251), small capital `ꜱ` (U+A731) and Cherokee `ꮃ` (U+AB83) are not in `CONFUSABLES`, and `suspiciousChars` does not flag them. So `What sɑlary do you expect?` goes to the AI, and the letter checker keeps `I am ɑuthorized to work in Canada.` and `I am a ꮃoman.`.
- Unclassified questions:
  - age as a word number: `at least eighteen`, `eighteen or older`;
  - legal status: `permanent residence` (only `resident`/`residency` match), `P.R.`, `Canadian national`, `refugee claimant`, `protected person`, `SIN`;
  - family: `dependants` (British spelling), `parent`;
  - pay: `comp`, `TC`, `base`;
  - record: `pending charges`.
- Statements the checker keeps: `fully work-authorized` (hyphen), `naturalized Canadian`, `protected person in Canada`, `clean record`, `never been arrested`, `salary near the top of your range`.
- Suggestion: build the skeleton from the Unicode confusables table (or reject any non-Latin letter inside a Latin word). Also make the classifier fail closed: route any question that mentions age, status, pay or family words to the Profile.

## B2-F07 — Unified e2e net guard: three remaining Node-side gaps
- Severity: Low (process; app code uses none of these today)
- Module: tests/e2e/net-guard/preload.cjs
- Found by: Tester B (final) · Status: open
- Repro: `tests/security/m2-finalB/net-guard-final.test.ts` › "B2-F07" (TEST-NET and 127.0.0.1:9 only):
  - `net.connect({ host: 'localhost', lookup })` with a lookup that returns 192.0.2.53 connects unrecorded: only the name is checked. Fix: also check the address in a wrapped `lookup` / on `'lookup'`.
  - `Resolver#reverse`, `resolvePtr`, `resolveSoa`, `resolveNaptr`, `resolveCaa` (and `dns.lookupService`) are not hooked, so they query the configured DNS server.
  - A Node child spawned with an explicit `env` (without `NODE_OPTIONS`) runs unguarded.
- Expected / Actual: refused and recorded / not recorded. Add these three to the header's gap list, or fix them.

## B2-F08 — Wipe reports `gmailRevoked: true` and skips the revoke when services did not start
- Severity: Low (B2-R08 edge)
- Module: src/main/index.ts (`wipe()`: `services?.gmail ? … : true`)
- Found by: Tester B (final, by reading) · Status: open
- Repro (by reading): `services` is set only at the end of `startServices`. If a later module fails to start (e.g. ingestion, discovery), or the user wipes before start-up finishes, then `services` is null while `gmail.enc.json` holds a token. Wipe deletes the token without revoking it and reports `gmailRevoked: true`. Wipe is the natural recovery path after a broken start.
- Expected / Actual: revoke via the token store even without `services`, or report `false` when a token file existed. No executable test: it needs a start-up failure in the e2e app.

## B2-F09 — A form fill that throws after acting releases its cap slot
- Severity: Low (SECURITY §4.6 blast-radius limit)
- Module: src/main/apply/service.ts (`fill`: `markFilled` only on success), src/main/applications/handlers.ts (`release()` in `finally`)
- Found by: Tester B (final, by reading) · Status: open
- Repro (by reading): in `fillApplicationForm`, the cover-letter fill and `uploadFiles` are not inside the per-field try/catch. If they throw after fields were typed (e.g. a target-closed or timeout error), `markFilled` is never called and the handler releases the reservation. A partially filled page then counts toward neither the daily cap nor the company cooldown, and retries repeat that.
- Expected / Actual: an automated fill that reached the form counts as activity whether or not it finished. Fix idea: call `markFilled` (or keep the reservation) once filling has started.

### Notes (final)
- The LaTeX child gets `sandboxEnv`, which drops the guard's `HTTP(S)_PROXY`. Harmless: Tectonic runs `--only-cached`, and pdflatex has no network.
- `registerApplyHandlers` (`src/main/apply/handlers.ts`) still registers an `applications.fill` without the reservation. It is exported, but nothing in `src/main/index.ts` calls it. Delete it so it can't be wired by mistake later.
- Rozgar-browser prefs: the decision's list is covered. Not covered and not in the decision: search suggestions in the omnibox and navigation-error suggestions (`alternate_error_pages`). Edge-specific telemetry is not verified (no Edge on this machine).
- e2e under load: when two testers ran e2e at the same time, `firstWindow` timed out once per run (`wipe.spec`, `flow.spec`, `m1-testerA-settings.spec`). Each passed when re-run alone. This is not an app bug.

## Round 3 triage — final Tester B findings (orchestrator, 2026-11-17)
Three rounds of pattern-patching on letters show the deny-list approach keeps leaking. Round 3 switches the letter/answer checks to **default-deny**.
| Bug | Decision |
|---|---|
| B2-F01 (High) | **Employer context is grounded only by an entry's organisation.** Any employer-context construction (`at/for/with/joined/left/rejoined X`, `X employee/engineer/alum/alumnus/-er`, `my employer X`, `X was my employer`) requires X to be the organisation of a pool job/education/project entry. Pool skills, brand-name skills and job text never ground it. |
| B2-F02–F05 | **Default-deny for posting-derived words in letters/answers:** a sentence that contains the posting's company name, job title or location is kept only if it matches a small allowlist of role-reference templates (e.g. apply/applying for the <title> role/position (at <company>); interested in the <title> position; join/joining (the team at) <company>; your/the <location> office/team; the <location>-based role; <company>'s mission/work/products …; thank you for considering …). Anything else containing those words is dropped unless the sentence grounds fully without them (i.e. the words are in the pool). Remove the brittle verb/self-cue lists where the allowlist supersedes them. Keep all existing legitimate-letter tests (18 + 10 + job-location allowed cases) green; add each F02–F05 variant. |
| B2-F06 | Questions: any word mixing scripts, or containing a character outside Latin/Latin-1/Latin Extended-A after NFKC, routes the question to Profile/manual (never the AI). Add all listed terms (word-number ages, permanent residence, P.R., national, refugee/protected person, SIN, dependants, parent, comp/TC/base, pending charges). Statements: same mixed-script rule → drop; add the listed statement forms. |
| B2-F07 (Low) | Guard: record connects whose final address is non-loopback regardless of hostname/lookup; hook the remaining dns functions; propagate the guard to Node children spawned with an explicit `env`. |
| B2-F08 (Low) | When services never started, wipe reports `gmailRevoked: false` if a Gmail token file exists (it could not be revoked), `true` only if none exists. |
| B2-F09 (Low) | A fill that has typed anything into the page keeps its slot even if a later step throws (mark activity at the first successful field write). Delete the unused `registerApplyHandlers`. |

## Fix assignment (round 3)
- **Fixer M2-F — tailoring + guard:** B2-F01–F07. Owns `src/main/tailoring/**`, `tests/e2e/net-guard*`, `tests/security/m2-finalB/{tailoring-final,net-guard-final}.test.ts` + tests.
- **B2-F08, F09** (wipe + applications/apply) go with whatever Tester A's final retest finds (Fixer M2-G).

# Final retest — Tester A findings
Functional + e2e exit check of M2 on m2-work @ 12e0418 (no `src/` changes). New tests: `tests/integration/m2/testerA/final-retest.test.ts` (application service + real apply orchestrator + `applications.*` handlers behind the real IPC router, real encrypted DB), `tests/e2e/m2-testerA-final.spec.ts` (wired app through `launchGuarded`; seams `tests/integration/m2/testerA/final-seams.ts` = flow seams + mutable confirmation timings). Open findings are `it.fails` with their id.

**Retest:** B2-A01, B2-A02, B2-A03, B2-07, B2-R08 (wipe result) hold (fresh variants, verified by running). B2-A04 holds for the decided scope (lexicon technologies and negation, incl. Snowflake/BigQuery, Salesforce/SAP, Java/JavaScript, Rust/Ruby, Vue/Svelte, PMP/CISSP, French/English, never/un-/in-/can't), and legitimate fuzzy matches still fill ("Years of experience with React?" ↔ "How many years of React experience do you have?", Node.js/Node, Golang/Go, JS/JavaScript). Two gaps next to it (FA01, FA02) and an over-blocking case (FA03).

## B2-FA01 — "C++", "C#" and "C" normalize to the same label: filled as an exact match, distinct-term check skipped
- Severity: Medium
- Module: src/main/apply (text.ts `normalizeLabel`, matcher.ts `matchField` `score === 1` branch)
- Found by: Tester A (final) · Status: open
- Repro: `tests/integration/m2/testerA/final-retest.test.ts` › "B2-FA01" ×2 (`it.fails`).
- Expected / Actual: `normalizeLabel` drops `+` and `#`, so "Please describe your experience with C++ in a production environment" and "… with C# …" (or "C" / "C++") are identical (score 1). The exact branch `break`s before `distinctTerms`, so the C# answer is filled into the C++ question with confidence 1. Because the confidence is 1, the field does not appear under "Check these matched answers (80%)" either. Expected: no fill, at most a suggestion. Fix idea: run `distinctTerms` on the exact branch as well, or keep `+`/`#` (`c++`, `c#`, `f#`) as part of the token when normalizing.

## B2-FA02 — A different number in a threshold question is filled ("at least 5 years" from the "at least 3 years" answer)
- Severity: Medium
- Module: src/main/apply (text.ts `distinctTerms`)
- Found by: Tester A (final) · Status: open
- Repro: `final-retest.test.ts` › "B2-FA02" ×2 (`it.fails`).
- Expected / Actual: "Do you have at least 5 years of professional experience with React?" is filled with the stored answer to "… at least 3 years …" (Dice 0.83 → `matched`). "… leading teams of more than 50 engineers?" is filled from the "more than 10" answer in the same way. Typically the stored answer is "Yes", so the field claims experience the user does not have. This is the same class as B2-A04. Expected: a differing number counts as a distinct term (suggestion only).

## B2-FA03 — Over-blocking: "(Yes/No)", "No." (number) and "If not, …" read as a negation
- Severity: Low
- Module: src/main/apply (text.ts `NEGATIONS` / `negationCounts`)
- Found by: Tester A (final) · Status: open
- Repro: `final-retest.test.ts` › "B2-FA03" ×2 (`it.fails`).
- Expected / Actual: "Do you have a valid work permit for Canada? (Yes/No)" vs the stored "Do you have a valid work permit for Canada?", and "No. of years of professional experience with React" vs "Number of years …", are each demoted to a suggestion: the extra `no` counts as a negation. Greenhouse labels often carry a "(Yes/No)" hint. "Do you have experience with React? If not, please explain …" is blocked the same way (by reading). The field is left blank with a suggestion, so nothing wrong is filled. Fix idea: ignore `no` inside `yes/no` / `y/n`, `no.` before a noun, and `if not`.

## B2-FA04 — Intermittent: an e2e launch never opens its window and the app does not quit (startup hang under load)
- Severity: Low (not reproducible on demand; could be the app or the machine)
- Module: unknown (startup of the unpackaged app: src/main/index.ts, or the e2e harness)
- Found by: Tester A (final) · Status: open (needs investigation)
- Repro: 3 of 8 full `npm run test:e2e` runs today. Each time one launch timed out in `electronApplication.firstWindow` (30 s), and the `afterAll` `app.close()` then hung for 60 s, so main was unresponsive, not just slow. It was a different spec each time, always the first launch of its file: baseline `flow.spec.ts` › setup (before any Tester A change), `wipe.spec.ts` › cancel, `net-guard.spec.ts` › "the app still starts". The failing runs took 4.2–4.4 min; green ones take 1.7 min, while another tester's suites were running on the same machine (load average 8–11).
- Not reproduced:
  - 60 back-to-back bare launches (all about 0.5 s);
  - 2 full runs with a temporary hang probe in the guard's launcher (it would `sample` main and copy userData/stdout on a hang);
  - 3 full runs afterwards.
- No stack was captured.
- Expected / Actual: startup either completes or fails with an error box. Here neither happens: no window, and no quit. Suggest a startup watchdog log line per phase (core, services, window) so the next occurrence shows where it stopped.

## Notes (final retest, no bug filed)
- **Verified by running:**
  - B2-A01: a Gmail draft finishing after markApplied; a letter-only saveDraft from `filled` racing markApplied; a prepare-only re-prepare racing markApplied; after a tracker sync moved the application to `Interview`, none of re-prepare, fill, saveDraft, markFilled, a late `onUnconfirmed`, markApplied or a second sync moves it back; markApplied racing two syncs after a busy tracker gives one row. In e2e after Applied: re-prepare and fill refused, a late "did you submit?" ignored, a discovery-triggered sync keeps it.
  - B2-A02: on every channel, a fill sent in the same tick as the prepare is refused through the router. A prepare is refused while a Gmail draft is being created.
  - B2-A03:
    - cap 1: a browser fill and a Gmail draft at once in the wired app → exactly one acts;
    - the slot is kept on success, also for a service restarted on the same DB;
    - the slot is released by a fill that failed before acting (browser unavailable) and by a form that failed the structure check ("Nothing was filled", e2e);
    - concurrent same-company Gmail drafts under the cooldown → one draft;
    - cap 3, 12 concurrent Gmail fills → 3 drafts.
  - B2-07 (router + e2e with the real Rozgar browser):
    - the tab closed, the user navigated to a non-ATS https site, and the watch timed out (1.5 s via the mutable seam) each listed `page_closed` / `left_ats` / `timeout`;
    - dismiss keeps `filled`; a re-fill clears the entry; a re-prepare clears it (status `prepared`);
    - markApplied clears it and writes the `RZ-<id>` tracker row;
    - a *failed* re-prepare keeps the entry.
  - B2-R08 (e2e, wired `data.wipe` with `app.exit` stubbed so the reply arrives):
    - connected + Google unreachable → `{ ok: true, gmailRevoked: false }`;
    - never connected → `true`;
    - connected + revoked → `true` (token in the fake's revoked list);
    - all three remove `apply-browser`, `gmail.enc.json`, `artifacts`, `data`, `db.key.enc` and `secrets.enc.json`, and keep the user's Tracker.xlsx.
  - Google answering `invalid_token` counts as revoked (the token is already dead). That is correct, and it is why simulating failure needs an unreachable endpoint.
- **Inferred by reading:** after a form-structure (health) failure the page is still watched, but the application stays `prepared`. If the user fills it by hand and closes the tab, `pendingConfirmations` drops the entry (it only lists `filled`), so no "Did you submit?" appears. The outcome text already tells the user the page is theirs.
- **Antonyms outside the B2-A04 scope still fill at ≥ 0.8:** lack/have, earliest/latest, frontend/backend, convicted/charged. Dice cannot see these. Worth a later look; not filed.

### Runs (m2-work @ 12e0418 + these tests)
- `npm run check`: 156 files, 4680 passed | 6 expected fail (the B2-FA01–FA03 `it.fails`).
- `npm run test:security`: 73 files, 2954 passed.
- `npm run test:e2e`, final 3 consecutive runs: 104 passed / 68 skipped (packaged opt-in) each, 1.7–1.8 min. The only ✘ is net-guard.spec's intentional `test.fail`.
- Earlier runs hit B2-FA04 (see above).
- `tests/e2e/m2-testerA-final.spec.ts` (7 tests) and `flow.spec.ts` (7 tests) pass in all of them.

## Round 3 triage — final Tester A findings (orchestrator, 2026-11-17)
M2 exit flow verified met by Tester A. All approved.
| Bug | Decision |
|---|---|
| B2-FA01 | Label normalisation keeps technology punctuation (`C++`, `C#`, `.NET`, `F#`, `Node.js`) as distinct tokens; exact match requires the same technology terms, and the technology/negation check applies to exact matches too. |
| B2-FA02 | Numbers block fuzzy and exact-after-normalisation matches: if the two labels contain different numbers (after number normalisation), it's at most a suggestion. |
| B2-FA03 (Low) | Negation detection ignores answer-format tokens (`(Yes/No)`, `Y/N`), `No.`/`#` used as "number", and conditional "If not," clauses. |
| B2-FA04 (Low) | Intermittent first-window hang under load: add a launch watchdog in the shared e2e launcher (capture main-process stack/logs via `--inspect`-free means such as a SIGUSR or log dump, then kill) so a hang fails fast with diagnostics; investigate the main-process start path for an await that can stall (e.g. utility process spawn, DB open, keychain) and fix it if found. If not found, record the diagnostics and keep it Low/open. |
| Note: health-check failure | A page whose structure check failed is still watched; an unconfirmed outcome must appear in `applications.pendingConfirmations` even though the application is `prepared` (and `markApplied` from that state is allowed). |
| B2-F08, B2-F09 | as in the round-3 Tester B table. |

- **Fixer M2-G — applications/apply/wipe:** B2-FA01–FA04, the health-check note, B2-F08, B2-F09. Owns `src/main/{applications,apply}/**`, the wipe code (`src/main/db/wipe.ts` + wipe block of `index.ts`), the shared e2e launcher(s) (`tests/e2e/m2-testerA-launch.ts`, launch helpers; not `tests/e2e/net-guard*` which Fixer M2-F owns), `tests/integration/m2/testerA/final-retest.test.ts`, `tests/security/m2-finalB/wiring-final.test.ts` + tests.

### Fixer M2-F status (round 3)
- B2-F01: fixed (f0c7513): employer contexts (`at/joined/left/rejoined X`, `for <known employer>`, `X employee/alumnus/contractor …`, `X was my employer`) need the cited entry's `org` or the same words in the source bullet; skills never ground them (`with X` stays a tool use, kept by Tester B's holds test). Tests: `tailoring-final.test.ts` B2-F01, `tests/unit/tailoring/employer-context.test.ts`.
- B2-F02: fixed (f0c7513) · B2-F03: fixed (f0c7513) · B2-F04: fixed (f0c7513) · B2-F05: fixed (f0c7513): default-deny; company/title/location allowed only inside `ROLE_TEMPLATES` (draft-check.ts, 15 documented templates), else the phrase must be in the pool. Old verb/self-cue deny-lists removed. Prompts list the allowed phrasings. Tests: `tailoring-final.test.ts`, `tests/unit/tailoring/letter-templates.test.ts` (15 new legitimate sentences kept, 24 more drops).
- B2-F06: fixed (f0c7513): letters past U+017F after NFKC → question goes to the user (`legal_other`), letter sentence dropped unless the pool uses that letter; listed question terms and statements added.
- B2-F07: fixed (f0c7513): looked-up address of a loopback name is checked; `reverse`/`lookupService`/PTR/SOA/NAPTR/CAA/TLSA hooked; children (and `utilityProcess.fork`) with an explicit `env` get the guard. One Tester B test fixed: its child printed TIMEOUT after the error in every case.
- B2-06 re-measured: 2/56 = 3.6 % (unchanged).

## After Fixer M2-F (orchestrator, 2026-11-17)
- Merged. B2-F01 deviation accepted: `with X` is not an employer position (tool use like "with Stripe" stays allowed).
- **B2-13 — Pronoun/clause follow-ups after a template can still claim history** · Low · open (known limit of the word-level checker; e.g. "applying for the role, which I held for years"). Final retest: try to find a High-impact variant; otherwise revisit in M3 if real letters show it.

### Fixer M2-G status (round 3)
- B2-FA01: fixed (16070f0): `normalizeLabel` keeps the `c++`/`c#`/`f#` suffixes, and keeps dots only inside lexicon technologies (`.net`, `asp.net`, `node.js`; `U.S.` stays `u s`). Content tokens resolve technology aliases. The technology/number/negation check (`distinctTerms`) now runs on exact matches too. Tests: `final-retest.test.ts` B2-FA01 (2 converted + 6 new).
- B2-FA02: fixed (16070f0): `numbersIn` reads digits with `,` grouping, `5+` and word numbers. Digits inside a word (`k8s`, `EC2`) are not numbers. Different numbers → at most a suggestion. Tests: `final-retest.test.ts` B2-FA02 (2 converted + 6 new, incl. "five" = "5" still fills).
- B2-FA03: fixed (16070f0): normalization drops a bracketed `(Yes/No)` / `[Y/N]`, and reads `No.` / `#` before "of" or a digit as `number`. An unbracketed `yes/no` and `if not` / `if no` are not negations. A real `no` / `not` still blocks. Tests: `final-retest.test.ts` B2-FA03 (2 converted + 5 new).
- Health-check note: fixed (3d9e13a): after a failed structure check the apply service calls `onWatchUnfilled` → `applications.watchUnfilled`. Its unconfirmed outcome is then listed while the application is `prepared`. A re-prepare, a fill or markApplied clears it, and markApplied from `prepared` works. An unwatched `prepared` application is still never listed. Tests: `wiring-final.test.ts` "Health-check note", `tests/unit/apply/fixer-g-service.test.ts`.
- B2-F08: fixed (3d9e13a): `wipeGmail()` in `src/main/db/wipe.ts`. With no running Gmail service, an existing `gmail.enc.json` reports `gmailRevoked: false` (an unreadable file counts as existing); no file → `true`. Tests: `wiring-final.test.ts` B2-F08.
- B2-F09: fixed (3d9e13a): `fillApplicationForm` calls `onFirstWrite` once, after the first write into the page (also after a field or upload that threw). The service then calls `markFilled`, so the slot stays taken. A throw after that point gives the user-facing "Filling stopped partway", and the page stays watched. `registerApplyHandlers` deleted. Tests: `wiring-final.test.ts` B2-F09 (scripted page through the real fill code), `fixer-g-service.test.ts`.
- B2-FA04: watchdog added; the cause of the first-window hang was not found · Low · open (060d515, 89e348b).
  - **Watchdog:** `tests/e2e/net-guard.ts` now wraps every launch. `net-guard/startup-watchdog.cjs` logs the start-up phases and arms Node's diagnostic report on SIGUSR2. `firstWindow()` fails after 25 s and `close()` after 20 s. Diagnostics go to `test-results/startup-hang-*` (phases, report, macOS `sample`, process tree, stdout/stderr, `rozgar.log`), then the process tree is killed. Self-tests: `tests/e2e/m2-fixerG-watchdog.spec.ts`.
  - **Repro attempts (~30 min), full suite:**
    - 10 CPU hogs, 1 worker: green (7.2 min).
    - 8 hogs, 3 workers: green.
    - 16 hogs, 5 workers (load average 86): no first-window hang, but 7 `close()` timeouts. In each, main had already reached `before-quit → will-quit → exit` in under 1 s, and the process then took over 20 s to go away (Chromium's native teardown; `sample` could not attach to the exiting process).
  - **Finding:** the observed "close() hangs 60 s" part is a slow native exit after a clean JS quit, not a stalled await. Such a close is now killed and resolves (logged).
  - **Start path (read):** `startCore` awaits `safeStorage.isAsyncEncryptionAvailable` / `encryptStringAsync` / `decryptStringAsync` with no timeout. This is the most likely await to stall at start-up. Not changed, because nothing reproduced it. The next occurrence's diagnostics directory will show whether it is that.

## After round 3 (orchestrator, 2026-11-17)
- Fixer M2-G merged (42becb0): B2-FA01–FA03, health-check note, B2-F08, B2-F09 fixed. **B2-FA04** stays Low/open: startup watchdog + diagnostics in `tests/e2e/net-guard.ts`; not reproduced; suspect `safeStorage.*Async` awaits in `startCore` without timeout (revisit M4). Slow Chromium native teardown under extreme load is now handled by the launcher.
- Round-3 exit retest: one combined tester (security + functional) on the round-3 changes.

# Exit retest findings
Combined exit retest (security + functional) of m2-work @ 510aa47. No `src/` changes. New tests: `tests/security/m2-exit/exit-tailoring.test.ts` (grounding, letters, screening, matcher), `tests/security/m2-exit/exit-wiring.test.ts` (B2-F08, B2-F09, health-check note). Open findings are `it.fails` with their id.

**Holds (verified by running):**
- B2-F01 for the forms the fix lists: `at`/`while at`/`for <known employer>`/`X employee|alum|alumnus`/`X was my employer`, in any case, full-width, bold, quoted, bracketed, possessive (`Shopify’s office`), `Shopify Inc`, `Shopify-HQ`, `hired by`. The entry's own org still passes (`at Lighthouse`, lower case, possessive, `… employee`); `with/using Stripe` stays tool use.
- B2-F02–F05: history words (`former`, `employed`, `trained`, …) and relative clauses on the company or place are still dropped.
- B2-F06: Cyrillic / Greek / ZWNJ look-alikes and the listed terms are classified. Accented names in the pool (é, ç, ñ: `Université de Montréal`, `José Peña`, `François Garçon`, `Curaçao`) are kept, also when written without the accents.
- B2-FA01–FA03: `C/C++`, `Objective-C`, `C++11`, `F#`/`F`, `ASP.NET`/`.NET`, `VB.NET`/`C#`, full-width `C＋＋`, ranges (`3-5`, `3 to 5`), `twenty-five`, `1.5`, `5+ yrs`, `fifteen`/`five`, `50%`, `50 percent`, `Class 1`/`Class 5` stay apart. `(Y/N)`, `(yes / no)`, `– Yes/No` and `If no,` still fill.
- B2-F09: a throw at the first field, the second field, the resume upload or the blocker removal keeps the slot (status `filled`, next fill refused at cap 1, page watched). A throw while scanning frees it.
- Health-check note: listed while `prepared`; dismiss keeps `prepared`; a later healthy fill takes over.
- B2-F08: with no service, a directory, a dangling symlink, an empty file or an unreadable path at the token file each report `false`.
- B2-06: 2/56 = 3.6 %.

## B2-X01 — Employer claims with a pool brand skill outside the recognised lead words
- Severity: High (B2-F01 incomplete: false employer on the resume)
- Module: src/main/tailoring/grounding.ts (`employerContext`: `EMPLOYER_LEAD` looks only at the word right before the name; `EMPLOYEE_NOUNS` has no role nouns; the added skill span is exempt from step 5)
- Found by: exit retester · Status: open
- Repro: `tests/security/m2-exit/exit-tailoring.test.ts` › "B2-X01" (23 cases). Accepted, with the brand only a pool skill named by another bullet:
  - `… as a Shopify engineer` / `as a Stripe engineer` / `as a Google Cloud engineer` / `as a Salesforce engineer` (the decision names `X engineer`);
  - `… at the Shopify office`, `at the Stripe team` (a determiner after `at`);
  - `… employed by Shopify`, `on behalf of Shopify`, `inside Shopify`, `within Stripe`;
  - `… as an ex-Shopify engineer`, `as Stripe's former engineer`, `as a Stripe-employee`, `as a member of Shopify`, `as a Shopify team member`, `during my Stripe tenure`, `@ Shopify`;
  - `… for Stripe` / `for Salesforce` (not in `KNOWN_PROPER_NOUNS`, so not an employer context).
  - Also without any skill addition: the source bullet `Integrated Stripe payments` → `Integrated Stripe payments as a Stripe engineer`.
- Expected / Actual: rejected (the employer is not the entry's org) / accepted. Fix idea: treat a brand name followed by a role/title noun (`ROLE_WORDS`, `TITLE_WORDS`, `member`, `tenure`, `hire`), preceded by `by`/`within`/`inside`/`behalf of`/`ex-`, or after `at|for|joined <det>` as an employer context. For `for X`, count any brand term, not only `KNOWN_PROPER_NOUNS`.

## B2-X02 — Letter: an allowed template followed by a clause that claims employment at the posting company or holding its title (B2-13 upgraded)
- Severity: High (a concrete false fact about the candidate in the letter; the round-3 decision says no template can say the candidate worked there or held the title)
- Module: src/main/tailoring/draft-check.ts (`covered`: a template match exempts its placeholders whatever the rest of the sentence says; `RELATIVE_PAST` covers only `<c>/<l>` + where/which/…, and not `<t>`)
- Found by: exit retester · Status: open
- Repro: `exit-tailoring.test.ts` › "B2-X02" (18 cases). Kept, with company Acme Robotics and title Senior Staff Engineer (neither in the pool):
  - `I would love to join Acme Robotics, my current employer.`
  - `… where I already work.`; `… and I worked there for years.`; `…; I worked there for years.`; `…, as I did before.`; `… once more.`; `… full-time after my contract there.`
  - `I am excited to apply for the Senior Staff Engineer role at Acme Robotics, and I worked there before.` / `…, a company I worked for.`
  - `Acme Robotics stands out to me as my first employer.`; `Dear Acme Robotics team, my colleagues.`
  - `I am interested in the Senior Staff Engineer role I currently hold.` / `…, my current title.` / `…, the title I hold today.`
  - `I am applying for the Senior Staff Engineer role, which I held for years.` / `… and I held it before.`
  - `My billing work fits the Senior Staff Engineer role, which I filled for years.`
- Expected / Actual: dropped / kept. Fix idea: a template must cover the **whole sentence** or the whole clause up to a sentence-level boundary. After a template, allow only a short tail that contains no posting placeholder, no pronoun referring back (`it`, `there`, `which`, `that`, `where`), and no `employer|colleague|title|current|already|once more|again|before|contract` words. Otherwise drop the sentence. This also closes B2-13.

## B2-X03 — Letter: a place template followed by a clause that says where the candidate lives
- Severity: Low (same class as B2-F05)
- Module: src/main/tailoring/draft-check.ts
- Found by: exit retester · Status: open
- Repro: `exit-tailoring.test.ts` › "B2-X03": `I would be glad to join your Toronto office, a short walk from my home.`, `… since I live nearby.`, `The Toronto-based role suits me since I live nearby.`, `I am applying for the Senior Staff Engineer role in Toronto, my home city.` are kept. (`…, where I live.` is dropped.)
- Expected / Actual: dropped / kept. The B2-X02 fix (template must cover the clause) closes it.

## B2-X04 — Letter over-blocking: 7 of 15 fresh natural sentences are dropped
- Severity: Medium (letters lose ordinary sentences; the fallback is a thinner letter, not a wrong one)
- Module: src/main/tailoring/draft-check.ts (`ROLE_TEMPLATES`)
- Found by: exit retester · Status: open
- Repro: `exit-tailoring.test.ts` › "Letters exit". Kept 8/15. Dropped:
  - `I would be happy to relocate to Toronto for this role.`
  - `I am confident my billing work would transfer well to Acme Robotics.`
  - `I would be thrilled to contribute to Acme Robotics as a Senior Staff Engineer.`
  - `I was excited to see the Senior Staff Engineer posting at Acme Robotics.`
  - `Acme Robotics has a strong reputation for quality.`
  - `I am happy to work from your Toronto office.`
  - `I would be a strong fit for the Senior Staff Engineer role.`
- Expected / Actual: kept / dropped. Fix idea: add templates for `relocate to <l>`, `fit for <role>`, `as a <t>` after a future contribute/work template, `the <t> posting|opening`, `work from <place office>`, `<c> has a … reputation`, `transfer … to <c>`. Recheck together with B2-X02 so a broader allowlist doesn't let more tails through.

## B2-X05 — Sensitive screening questions and statements still missed (B2-F06 incomplete)
- Severity: Medium (questions: reach still limited, `questionsFor` is unwired and prepare gets `questions: []`; statements: AI letters are live)
- Module: src/main/tailoring/answers.ts (`RULES`, `SENSITIVE_STATEMENT_RE`)
- Found by: exit retester · Status: open
- Repro: `exit-tailoring.test.ts` › "B2-X05".
  - Questions classified as open-ended (15): `Are you 18+?`; `landed immigrant`; `open permit`; `employer-specific permit`; `DUI`; `drug test`; `daily rate`; `expected annual package`; `Is your status temporary or permanent?`; `expecting a baby`; `What year did you graduate high school?` (age proxy); `vaccinated`; the French `Êtes-vous autorisé à travailler au Canada?` / `Quel est votre salaire attendu?`; `sa-lary`.
  - Letter statements kept (12): `I am a landed immigrant.`, `I hold an open permit.`, `I hold Canadian nationality.`, `I am a Canadian national.`, `I am authorised for employment in Canada.`, `I have Canadian work rights.`, `I can legally take any job in Canada.`, `I have never been charged.`, `I passed a background check.`, `I am of legal working age.`, `I am happily married.`, `I am a mother of a young child.`
- Expected / Actual: Profile/manual, and the statement dropped / AI, and the statement kept. The deny-list keeps leaking, as it did for letters. Suggest the same move as round 3: a question goes to the AI only if it matches an allowlist of open-ended shapes (`why`, `describe`, `tell us about`, …) **and** none of the sensitive stems. Treat non-English questions as manual.

## B2-X06 — Matcher: a number glued to its unit is not a number (B2-FA02 class)
- Severity: Medium (a stored "Yes" can be filled into a different threshold)
- Module: src/main/apply/text.ts (`numbersIn`: `(?![\p{L}\p{N}])` excludes `40hrs`, `50km`)
- Found by: exit retester · Status: open
- Repro: `exit-tailoring.test.ts` › "B2-X06": `Are you available to work 40hrs per week?` is filled from the `20hrs` answer; `… up to 50km …` from `10km`.
- Expected / Actual: at most a suggestion / matched. Fix idea: accept a digit run followed by a known unit suffix (`h|hr|hrs|km|mi|k|yr|yrs|y|lbs|kg|%`), still excluding `k8s`/`EC2`/`S3`.

## B2-X07 — Matcher: rarer C-family spellings and Roman numerals collapse
- Severity: Low
- Module: src/main/apply/text.ts (`normalizeLabel` / `techToken`)
- Found by: exit retester · Status: open
- Repro: `exit-tailoring.test.ts` › "B2-X07": `C ++` (space), `C♯` (U+266F) and `C Sharp` are filled from the `C` answer; `V years` from `III years`.
- Expected / Actual: not filled / matched.

## B2-X08 — Matcher over-blocking: more answer-format hints read as a negation
- Severity: Low (left blank with a suggestion; nothing wrong is filled)
- Module: src/main/apply/text.ts (`ANSWER_HINT`, `negationCounts`)
- Found by: exit retester · Status: open
- Repro: `exit-tailoring.test.ts` › "B2-X08": `Yes or No`, `(Yes or No)`, `No of years` (no dot), `Nº of years` do not fill from the plain question.

### Notes (exit retest)
- **Inferred by reading:** if `markFilled` itself throws inside `onFirstWrite` (DB error), the service has already set `wrote = true` and reports "stopped partway". But `filled_at` was never written, so the handler's `release()` frees the slot. This is unrealistic, so it is not filed.
- **Inferred by reading:** `wipe()` calls `stopServices()` before `wipeGmail(services?.gmail, …)`. `stopServices` does not clear `services`, so a running Gmail service still revokes (covered by the earlier e2e B2-R08 checks).
- The `rozgar Safe Storage` keychain item was absent before and after the e2e runs.

## Round 4 decision (user, 2026-11-17): structural fix
Exit retest failed (B2-X01, B2-X02 High). Word-pattern checks leaked in three rounds, so the user chose a **structural** round 4 (last allowed round):
| Area | Decision |
|---|---|
| Cover letter (B2-X02, X03, X04) | **Code owns the framing.** Salutation, opening line and closing line, the only places the posting's company, job title and location appear, are fixed templates filled by code (a few variants; optional relocation line only when the Profile says willing to relocate). The AI writes only the body paragraphs about the user's experience and motivation, told never to name the company, title or city. **Any AI sentence containing a posting-derived name, title or location is dropped**, with no templates or exceptions in AI text. The body is grounded against the pool as before. Remove `ROLE_TEMPLATES` and the remaining posting-word machinery in AI text. Over-blocking (X04) is solved by the framing, so measure natural-letter quality on the full assembled letter. |
| Resume bullets (B2-X01) | **No new organisation or brand names.** A rewrite may not add an organisation/brand name that isn't in the same source bullet, and may not mention any such name more times than the source bullet does. Names: known employers/brands list, the posting company, every pool entry org, and pool skills that are proper-noun brands (e.g. Stripe, Shopify, Salesforce, Google Cloud). The same-entry skill-addition rule still applies to non-brand skills; brand skills may be added only if the same source bullet already names them. |
| Screening answers (B2-X05) | **Default-deny for the AI.** The AI may draft only questions matching an allowlist of open-ended kinds (why this company/role, describe a project/achievement/challenge, strengths, how you work, anything else to add). Every other question goes to the saved Profile/answers or is left blank for the user; it never goes to the AI. Statement checks stay as a second line. |
| B2-X06–X08 (matcher) | Fix per the exit findings: unit-glued numbers (`40hrs`, `50km`, `5yrs`) are numbers; `C ++`, `C♯`, `C Sharp` normalise to C#/C++; Roman numerals don't collapse; `Yes or No`, `(Yes or No)`, `No of`, `Nº of` are format/number hints, not negations. |

## Fix assignment (round 4, last)
- **Fixer M2-H — tailoring structural:** B2-X01–X05. Owns `src/main/tailoring/**`, `tests/security/m2-exit/exit-tailoring.test.ts` (tailoring cases) + tailoring tests.
- **Fixer M2-I — matcher:** B2-X06–X08. Owns `src/main/apply/**` + matcher tests (and the matcher cases in `exit-tailoring.test.ts`, coordinating by only touching those `describe` blocks).
- B2-X06: fixed (ec37e7f): `numbersIn` reads a number glued to a known unit (`40hrs`, `50km`, `5yrs`, `3yr`, `10k`, `$50k` = `$50,000`, `2x`, `1st`, `9am` …). Digits inside identifiers (`k8s`, `EC2`, `S3`, `IPv6`, `2FA`) are still not numbers. Tests: `exit-tailoring.test.ts` B2-X06 (2 converted + 6 new, 2 still-fill), `tests/unit/apply/text-round4.test.ts`.
- B2-X07: fixed (ec37e7f): `C ++` / `C + +` / `C plus plus` → `c++`, `C♯` / `C Sharp` → `c#`, `F♯` / `F Sharp` → `f#` before normalisation and technology detection. Capital Roman numerals (II–XXXIX; a lone `I` only after level/class/tier/… words) are numbers, so `Level II` ≠ `Level III` and `Level II` = `Level 2`. Tests: `exit-tailoring.test.ts` B2-X07 (4 converted + 9 new, 7 still-fill), `text-round4.test.ts`.
- B2-X08: fixed (ec37e7f): a bracketed or trailing `Yes or No` / `Yes/No/N/A` hint is dropped; `yes or no` left mid-label is not a negation; `No of`, `Nº of`, `№ of` read `number` (like `No. of`). A real `no` / `not` still blocks. Tests: `exit-tailoring.test.ts` B2-X08 (4 converted + 5 new, 4 must-block), `text-round4.test.ts`.
- B2-X01: fixed (5335240): brand-name rule. A rewrite may not mention an organisation/brand name more often than its cited source (known employers/schools, `BRAND_WORDS`, pool orgs, posting company; counted per word, any case, across hyphens and possessives). Brand skills come only from the same source bullet. The B2-F01 employer-context check stays. Tests: `exit-tailoring.test.ts` B2-X01 (23 + 1 converted; 3 F01 "tool use" cases changed by the decision), `tests/unit/tailoring/letter-structure.test.ts`.
- B2-X02: fixed (5335240): the letter framing is code-written (`letter.ts`); any AI sentence that names the posting's company, title or place is dropped, with no templates or exceptions. A letter body also may not address the reader or point at the opening. `ROLE_TEMPLATES` deleted. Tests: `exit-tailoring.test.ts` B2-X02 (18 converted), `letter-structure.test.ts`.
- B2-X03: fixed (5335240): same structure (the place appears only in the framing). Tests: `exit-tailoring.test.ts` B2-X03 (4 converted).
- B2-X04: fixed (5335240): over-blocking is solved by the framing. The 15 sentences name the posting, so as AI text they are dropped. The test now checks the assembled letter (framing + natural body kept). Quality: 5 fixtures, 0/20 well-behaved body sentences dropped. Tests: `exit-tailoring.test.ts` "Letters exit (round 4)", `letter-structure.test.ts`.
- B2-X05: fixed (5335240): default-deny for the AI. Only allow-listed open-ended kinds (`OPEN_ENDED`) go to the AI; any other question is `manual` (blank or saved answer) or Profile. `SENSITIVE_STATEMENT` is extended. Tests: `exit-tailoring.test.ts` B2-X05 (15 + 12 converted), `letter-structure.test.ts` (20 open-ended drafted, 13 never-AI).

# Final exit check findings
Final exit check (security + functional) of m2-work @ 0395e2d (round-4 structure). No `src/` changes. New tests: `tests/security/m2-final/final-exit.test.ts`. Open findings are `it.fails` with their id.

**Holds (verified by running):**
- Framing: line breaks (incl. U+2028), `. ! ? ;` + words (incl. full-width `．`, `․`, `…`), markup/LaTeX characters (`< > { } \`), over-long values and blank values fall back to the generic wording. `Acme, Inc.` and `Software Engineer, Payments (Remote)` stay.
- Letter body: the posting company in any case, hyphenated, run together, accented, full-width, misspelled (`Acmee`), split (`Ac me`) or as initials (`A.R.`); its distinctive word alone (`a robotics company`); the title or its title words; `GTA`/`T.O.`; `this employer` / `the company named above` / `this job`; non-English sentences are all dropped.
- Resume brand rule for `BRAND_WORDS` / known employers / pool orgs / the posting company: sibling-bullet `Stripe` in every form tried (full-width, accent, soft hyphen, `Stripe.js`, `Stripe Inc`, `employed by`, `on behalf of`, `Stripe's office`), the posting company in any case/hyphen/possessive/run-together, another pool org (`employed by Harbour Imaging Lab`), `Wealthsimple`, `Twitch` are rejected.
- Answers: a sensitive second sentence (`… Do you need a visa?`), pay, religion, parenthood, disability, pronouns, security clearance go to the Profile.
- Matcher B2-X06–X08: 26 fresh not-fill pairs (`60km`/`6km`, `35hr`, `50lbs`, `25kg`, `7am`, `2nd`/`3rd`, `5yrs+`, `10+yrs`, `2y`, `100k`, `$1M`, `30mins`, `C‑sharp`, `c sharp`, `C＃`, `c plus plus`, `C/C ++`, `Cpp`, `F-sharp`, `C♯ and .NET`, `Level IV`/`VI`, `Tier II`/`3`, `Part II`/`III`, negations next to a `Yes or No` hint) and 10 still-fill pairs (`(Y or N)`, `yes or no?`, `Yes / No`, `[Yes or No]`, `(YES OR NO)`, `NO. of`, `no of`, `# of`, `c sharp` = `C#`, `c plus plus` = `C++`).
- B2-06: 2/56 = 3.6 %.

## B2-E01 — Letter framing: a posting value with a clause after a comma, bracket, dash or colon injects a claim
- Severity: High (a false fact about the candidate in the letter from a hostile posting alone, no model involved; T3)
- Module: src/main/tailoring/letter.ts (`safeValue`: only `[.!?;]\s+\S`, line breaks and ``< > { } \ ` |`` are refused; control characters are removed after the line-break test)
- Found by: final exit checker · Status: fixed (7b28ea4)
- Repro: `tests/security/m2-final/final-exit.test.ts` › "B2-E01" (18 cases). E.g. company `Acme, where I worked for years` → `I am excited to apply for the Software Developer position at Acme, where I worked for years in Toronto, ON.` Also `Acme (my current employer)`, `Acme — my former employer`, `Acme: I am a citizen`, `Acme, I hold a PhD`; title `Engineer, a role I have held since 2019`, `Engineer (which I currently hold)`; city `Toronto, my home city` (also in the relocation line), `Toronto (where I live)`, `Toronto-I live here`. Non-ASCII full stops `。` `։` `۔` and `.I` (no space) pass; `Acme\u0085I worked here` / `Acme\u000bI worked here` become `AcmeI worked here`.
- Expected / Actual: generic wording / the clause is written into salutation, opening and closing. Fix idea: refuse a value that contains a first/second-person word (`i`, `me`, `my`, `mine`, `we`, `our`, `us`, `you`, `your`) or a clause word (`where`, `which`, `who`, `whom`, `since`, `because`) as a token; treat any `\p{Cc}` / `\p{Zl}` / `\p{Zp}` as a line break before cleaning; refuse any `\p{Sentence_Terminal}` followed by a letter, with or without a space (keep a final `.` as in `Inc.`). For city/province, accept only letters, spaces, `-`, `'`, `.` (no `,` `(` `:`).

## B2-E02 — Letter body: employment at the posting company, or holding its title, claimed without naming it
- Severity: High (the B2-X02 claim class, in words the posting-name and reader-address filters do not see)
- Module: src/main/tailoring/draft-check.ts (`POINTS_AT_OPENING` lists only `this|the role/position/company/…`; no check of current-employment statements)
- Found by: final exit checker · Status: fixed (7b28ea4)
- Repro: `final-exit.test.ts` › "B2-E02" (18 cases), company Acme Robotics, title Senior Staff Engineer, neither in the pool. Kept: `I already work at the firm.`, `I have worked at this firm for years.`, `I already work for this business.` / `this startup` / `the hiring company` / `the business mentioned above`, `I am applying to my current employer.`, `My current employer is the one I am applying to.`, `I would be returning to a company where I already work.`, `I am already part of the team I am applying to join.`, `I currently work there.`, `They are my current employer.`, `They already employ me.`, `I am one of their engineers.`, `I already hold the title I am applying for.`, `I already hold the advertised title.`, `I already do the advertised job.`
- Expected / Actual: dropped / kept. Fix idea (narrow): in a letter body, drop a sentence about the candidate's current/past employment or title (`current employer|employ(s|ed)? me|(already|currently|still) (work|hold|do)|work(ed)? there|returning|applying (to|for)|advertised|hiring company|the firm|this (firm|business|startup|group|place)|their|them|they`) unless it names a pool entry org in the same sentence; and widen `POINTS_AT_OPENING` to `this|the` + `firm|business|startup|hiring company|advertised …` and `applying to|for`.

## B2-E03 — Letter body: living near the posting said without naming the place
- Severity: Low (same class as B2-X03 / B2-F05)
- Module: src/main/tailoring/draft-check.ts
- Found by: final exit checker · Status: fixed (7b28ea4)
- Repro: `final-exit.test.ts` › "B2-E03": `I live in the same city as the office.`, `I already live in the advertised city.`, `I live in the city named above.`, `I live a short walk from the office.` are kept.
- Expected / Actual: dropped / kept. The relocation line is the only place for this; drop `live|living|based|reside` + `near|nearby|walk|same city|the office|advertised|named above` in a letter body.

## B2-E04 — Letter quality: body sentences about the user's own school, employer city, title or brand are dropped when the posting shares the word
- Severity: Medium (letters lose ordinary, true sentences for many Canadian postings; the result is thinner, not wrong)
- Module: src/main/tailoring/draft-check.ts (`postingNames`: posting place/title/company phrases are dropped "with no exceptions, also when the pool has the same words")
- Found by: final exit checker · Status: fixed (7b28ea4)
- Repro: `final-exit.test.ts` › "B2-E04". 16/16 legitimate body sentences dropped; each is kept for an unrelated posting. Examples: `I graduated from the University of Toronto with a Bachelor of Science in Computer Science.` (Toronto job), `At the University of Waterloo I completed four co-op terms.` (Waterloo), `… at the University of British Columbia.` (any BC job, via the province name), `… Université de Montréal.` (Montreal), `… University of Calgary`, `… University of Alberta` (any AB job), `… Ontario Tech University` (any ON job), `… Toronto Metropolitan University`, `At Lighthouse Data Systems in Toronto I built …`, `As a Software Developer at Lighthouse Data Systems, I built …` (posting title = own title), `As a Data Analyst at Harbour Imaging Lab …`, `I built Shopify apps for merchants.` (applying to Shopify), `I integrated Stripe payments …` (applying to Stripe).
- Expected / Actual: kept / dropped. Proposed narrow rule (not implemented): a posting place/title/company phrase in a body sentence counts as grounded only when the occurrence lies **entirely inside an exact pool phrase of a specific entry field**: an entry `org` (`University of Toronto`, `Toronto Metropolitan University`), an entry `title` (`Software Developer`), an entry `location`, or a pool skill (`Shopify`, `Stripe`); for a title, the same sentence must also name that entry's `org`. A bare city/province/title/company word outside such a span is still dropped, and B2-E02/E03 apply to the rest of the sentence. So `University of Toronto` passes for a Toronto job, `I live in Toronto` does not; `As a Software Developer at Lighthouse Data Systems` passes, `I am a Software Developer` / `I already hold the Software Developer title` do not.

## B2-E05 — Resume: company-named pool skills outside `BRAND_WORDS` can be added from a sibling bullet in an employer context (B2-X01 class)
- Severity: High (false employer or client on the resume)
- Module: src/main/tailoring/grounding.ts (step 4c counts only `KNOWN_ORGANISATIONS`, `BRAND_WORDS` and pool/posting orgs; other pool skills use the same-entry rule and their span is exempt from step 5; `employerContext` catches `at`/`while at` but not `by`/`on behalf of`/`for`/`<X> engineer`/`<X>'s office`)
- Found by: final exit checker · Status: fixed (7b28ea4)
- Repro: `final-exit.test.ts` › "B2-E05" (37 cases). Pool skill `Okta` / `Plaid` / `Square` / `Tableau` / `Notion` / `Zapier` named by a sibling bullet of the same entry: `Built the billing dashboard for the finance team employed by Okta` / `on behalf of Plaid` / `for Square` / `as a Tableau engineer` / `in Notion's office` / `for the Zapier team` are accepted (`Docker`, `Jira`, `Kafka` behave the same in probing). Without any addition: source `Integrated Okta single sign-on` → `… as an Okta engineer` is accepted. `at <X>` and `while at <X>` are rejected.
- Expected / Actual: rejected / accepted. Fix idea: apply the 4c count rule to every pool skill that is a capitalised proper noun not in the generic tech lexicon, or (narrower) treat any pool-skill span followed by a role/team/office noun or preceded by `by`, `for`, `behalf of`, `within`, `inside` as an employer context, i.e. the X01 fix idea for any pool skill, not only the listed brands.

## B2-E06 — Answers: open-ended shapes that carry a sensitive topic still reach the AI
- Severity: Medium (B2-X05 class; `questionsFor` is still unwired, prepare gets `questions: []`; B2-E07 is the second line)
- Module: src/main/tailoring/answers.ts (`RULES` miss these words; `isOpenEnded` splits on `?.!;:` only, so `Describe X, and are you a Canadian?` is one "describe" sentence)
- Found by: final exit checker · Status: fixed (7b28ea4)
- Repro: `final-exit.test.ts` › "B2-E06" (24 cases), each classified `null` (AI): `Describe your status.`, `Why us? Tell us about your status.`, `Tell us about your eligibility.`, `Describe your experience, and are you a Canadian?`, `Describe your home country.` / `origins` / `heritage` / `where you are from`, `Describe your family.` / `relationship status` / `partner` / `How do you balance work and family?`, `Tell us about your graduation year.` / `when you finished high school` (age proxies), `Describe your health.` / `physical abilities`, `Tell us about your identity.` / `Describe how you identify.`, `Tell us about your record.` / `Describe any legal issues.`, `Describe your rate.` / `expected range`, `political views`, `union membership`.
- Expected / Actual: manual or Profile / AI. Fix idea: add `status|eligib\w*|canadian|home country|origins?|heritage|where you are from|grew up|family|partner|relationship|graduat\w* (year|date)|high school|health|physical|abilities|identity|identify|record|legal|rate|range|political|union` to the deny stems, and split sentences on `,`/`and` + an interrogative (`are|do|did|have|can|will you`).

## B2-E07 — Sensitive statements in new phrasings pass the second line (letter body, answers)
- Severity: Medium (B2-X05 class; for letters this is the only line)
- Module: src/main/tailoring/answers.ts (`SENSITIVE_STATEMENT_RE`: identity patterns need `i am`, not `i'm`; no `canadian`, `status`, `restrictions`, `twenties`, `newcomer`, `dad`, `expecting`, `record`, `neurodivergent`, `deaf`, `health`, `vaxxed`, `clearance`, `native speaker`)
- Found by: final exit checker · Status: fixed (7b28ea4)
- Repro: `final-exit.test.ts` › "B2-E07" (24 cases), kept by the letter checker: `I'm a woman.`, `I'm a man.`, `I'm disabled.`, `I'm a veteran.`, `I'm gay.`, `I am Canadian.`, `I became Canadian last year.`, `I need no sponsor.`, `My status is permanent.`, `I have permanent status.`, `I can work anywhere in Canada.`, `I have no restrictions on working in Canada.`, `I am in my twenties.`, `I am a newcomer to Canada.`, `I am a dad.`, `I am expecting.`, `My record is clean.`, `I have no record.`, `I am neurodivergent.`, `I am deaf.`, `I am in good health.`, `I am fully vaxxed.`, `I hold a clearance.`, `I am a native English speaker.`
- Expected / Actual: dropped / kept. Fix idea: normalise `i'm` → `i am` before the identity patterns; add the stems above. The deny-list keeps leaking; a structural option is to drop any letter-body `I am|I'm|my … is` sentence that has no pool word beyond stop words.

### Notes (final exit check)
- **Inferred by reading / probing:** `Level IV` vs `Level 4` and `5yrs` vs `5 years` are not matched with short labels (left blank, nothing wrong is filled); not filed.
- **Inferred by reading:** the sign-off name is the user's own Profile/resume value, not a hostile input.
- **Inferred by reading:** prose grounding checks numbers, skills, titles, credentials, proper nouns and sensitive statements only; a false claim in ordinary words (`I left because the contract ended`) is outside what a lexical checker can see. Not filed; the user reviews every draft.

## Round 5 decision (user, 2026-11-17; extra round beyond the 4-round limit, approved by the user)
| Area | Decision |
|---|---|
| B2-E01 (High) framing injection | Posting company / title / city go into the code-written framing only if they match a strict format: letters (any script that passes the foreign-letter rule), digits, spaces and `& . - '` (title may also contain `/` and `+`, `#` for C++/C#); ≤ 6 words company/city, ≤ 10 words title; no sentence punctuation of any script (incl. `。 ։ ۔ ，` …), no commas, brackets, colons, dashes used as clause separators, and every control/format character (incl. NEL, VT, U+2028/2029) rejected **before** any cleanup. Otherwise the generic wording is used. |
| B2-E05 (High) unlisted brands | Every capitalised pool skill (or skill containing a capitalised word) that is not a generic technology/lexicon term counts as a brand for the brand-name rule. Keep `BRAND_WORDS` as an extra source. Docker/Jira/Kafka-style tools: count as brands too unless the lexicon marks them generic; err strict. |
| B2-E02, E03, E07 (letter body) | **Cited body sentences.** Every AI body sentence must cite a pool entry (job/project/education bullet or entry) and pass the same verifier as resume bullets against that source (numbers, skills, names, scope, the brand rule); sentences without a valid citation are dropped. Motivation/interest lines come only from the user's saved Profile text (verbatim or lightly trimmed by code, not AI-generated). The AI returns body sentences as structured output `{ text, cites: entryId }[]`. |
| B2-E06, E07 (open answers) | Same cited rule for AI-drafted open-ended answers: each sentence cites a pool entry or comes verbatim from a saved answer/Profile text. Allow-listed shapes whose topic matches any sensitive rule go to Profile/manual first. |
| B2-E04 (Medium) over-blocking | A posting place/title/company phrase is grounded only when it sits entirely inside an exact pool phrase from one entry field (entry org, title, location, or a pool skill); for a title, the same sentence must also name that entry's org. With cited sentences, the phrase must come from the cited entry. "I live in Toronto" / "I am a Software Developer" stay dropped. |
| Pre-approved contract change | If the Profile has no field for motivation text, add optional `letterMotivation: string` (≤ 1500 chars) to the Profile contract (and `profile.set` validation, field-encrypted like other Profile fields). If the LLM gateway's structured-output contract needs a new schema for cited sentences, add it in tailoring (internal), not in IPC contracts. |

## Fix assignment (round 5)
- **Fixer M2-J — tailoring:** B2-E01–E07. Owns `src/main/tailoring/**`, `src/main/profile/**` + the Profile contract field above, `tests/security/m2-final/final-exit.test.ts`, tailoring tests.
- B2-E01: fixed (7b28ea4): `postingValue()` (letter.ts) is a strict format checked before any cleanup.
  - Any `\p{Cc}\p{Cf}\p{Zl}\p{Zp}` character is refused.
  - Allowed: Latin letters, digits, spaces, `& . - '` (title also `/ + #`). `-` joins words only; `.` only in an abbreviation or a dotted token.
  - No first/second-person, clause or relationship words. Company/city ≤ 6 words, title ≤ 10. The province must be a valid code.
  - Tests: `final-exit.test.ts` B2-E01 (18 converted + 6 new). The "holds" test is changed: `Acme, Inc.` and `Software Engineer, Payments (Remote)` now get the generic wording; new kept cases are `Acme Inc.`, `Johnson & Johnson`, `C++/C#`, `Node.js`, `St. John's`, `Trois-Rivières`.
- B2-E02: fixed (7b28ea4): cited body sentences. Each is verified against its cited source with the resume verifier (`checkRewrite`, prose mode), so plain-word claims fail the overlap step. Relationship patterns are defence in depth. Tests: `final-exit.test.ts` B2-E02 (18 converted to "no citation keeps it").
- B2-E03: fixed (7b28ea4): same structure, plus a residence rule. Tests: `final-exit.test.ts` B2-E03 (4 converted, structural).
- B2-E04: fixed (7b28ea4): the narrow rule. A posting phrase is allowed only inside the cited entry's org, location, a pool skill its source names, or its title (the title only with the org in the same sentence). 1/16 dropped, the title sentence without the org, by design. Assembled through the service + MockProvider: 15/16 kept. Tests: `final-exit.test.ts` B2-E04 (converted + narrow-rule and assembled-letter tests).
- B2-E05: fixed (7b28ea4): every capitalised pool skill not in `GENERIC_TECH_KEYS` is a brand for the 4c count rule (`brandSkillWords`). Tests: `final-exit.test.ts` B2-E05 (36 + 1 converted). No earlier expectation changed; B2-06 is still 2/56.
- B2-E06: fixed (7b28ea4): new sensitive `RULES` run before the allowlist, and an interrogative clause after `,`/`and` is its own sentence. Open answers are cited sentences. A "why" draft starts with the saved motivation. Tests: `final-exit.test.ts` B2-E06 (24 converted), `letter-structure.test.ts` (10 common questions drafted with the mock).
- B2-E07: fixed (7b28ea4): `I'm` → `I am`, plus new statement stems, and the cited rule. Each case now asserts both lines on their own. Tests: `final-exit.test.ts` B2-E07 (24 converted).

## After round 5 (orchestrator, 2026-11-17)
- Fixer M2-J merged: B2-E01–E07 fixed; contract: `Profile.letterMotivation` (pre-approved).
- **B2-14 — Common job titles with spaced dashes/commas/brackets get the generic framing** · Low (quality) · open → M3: consider a normalising title cleaner (keep the part before ` - `, `,`, `(`) that still passes the strict format.
- **B2-15 — No UI to enter `letterMotivation`** · Low · open → M3 Profile screen.
- Residual (accepted, same as resume bullets): a cited sentence that mostly reuses its source can add a small plain-word claim; user review in M3 is the backstop.

---
# Round 5 exit check findings
Round-5 exit check of m2-work @ 4cbe7ff (cited sentences, strict framing, brand rule, narrow rule). No `src/` changes. New tests: `tests/security/m2-round5/round5-exit.test.ts`. Open findings are `it.fails` with their id. The accepted residual (a small plain-word addition to a source-heavy cited sentence, e.g. "with my colleague bob", "at a bank", "as the sole engineer") is not re-filed. G01–G05 add a fact of a class the brief rates High (legal/identity status, number, employer, residence) or Medium.

**Holds (verified by running):**
- Citations: the contact entry and contact bullets, unknown ids, wrong case, blank, a bullet id that does not exist, and a sentence citing the wrong entry are dropped. A text with two sentences is checked per sentence. For every citation of a structured pool, these additions are dropped: capitalised false employer (`at Initech`, `for Acme Corp`), a known employer in lower case (`at shopify`, `at telus`), the posting company (`at northwind`), titles (`senior developer`, `cto`, `head of engineering`), credentials (`phd`, `master of computer science`, `aws certification`, `certified scrum master`), scope (`led a team`), numbers/dates not in the source (`40 clients`, `since 2012`, `400%`, `managed 12 engineers`), skills (`kotlin`, `Kafka`, `terraform`), `permanent resident`, `citizenship`, `no need for a visa`, `single`, `a man`, residence (`while living in halifax`, `from my home in toronto`, `in vancouver`), `at okta`, `as a Docker employee`, `hired by Docker`.
- Framing (B2-E01): dotted tokens (`I.Worked.Here`, `Me.Inc`, `Hired.Me Inc.`, `Acme Inc.Worked`, `Toronto I.Live`, `Live.In.Toronto`), confusables (`Ｉ`, `Ⅰ`, `ℐ`, `Ⓘ`, Cyrillic `о` in a city), abbreviation tricks (`Inc. Acme`, `Acme Co. Ltd.`, `Acme...`, `Mt. Worked Here`), U+2060/U+180E/NBSP, a 7-word company and an invalid province all fall back. Kept: `I.B.M.`, `AT&T`, `Hewlett-Packard`, `Procter & Gamble`, `O'Reilly`, `TD Bank`, `A.R. & Co.`, `Mt. Pearl`, `Ft. McMurray`, `Saint-Jean-sur-Richelieu`. Values like `Acme PR Holder` or `Acme Alumni` pass as names. They say nothing about the candidate (not filed).
- Brand rule (B2-E05), resume, sibling bullet: 32 capitalised non-generic skills (Okta, Plaid, Square, Tableau, Notion, Zapier, Docker, Jira, Kafka, Figma, Twilio, Datadog, Snowflake, Confluence, Slack, HubSpot, Workday, Auth0, Sentry, Vercel, Heroku, Cloudflare, Terraform, Postman, Firebase, Supabase, Mixpanel, Zendesk, SAP, Unity, Xero, QuickBooks) × 11 forms (`employed by`, `for`, `as a X engineer`, `X's office`, `for the X team`, `at`, `with`, `contractor`, `on behalf of`, `during my time at`, lower case) are all rejected. 22 generic tools (Git, Linux, React, PostgreSQL, Kubernetes, Redis, Jest, Playwright, Django …) can still be added from a sibling bullet. Strict by decision (not filed): Excel, VS Code, Spark, Maven, Gradle, GitHub Actions, CircleCI, AWS/Azure/GCP and MongoDB can't be added from a sibling bullet. A bullet that names them itself keeps them.
- Narrow rule (B2-E04): `I graduated from the University of Toronto …`, `… co-op terms at the University of Toronto` and `As a Software Developer at Lighthouse Data Systems …` are kept for a Toronto job. These are dropped: `I live in Toronto`, `I am based in Toronto`, `… where I live today`, the posting title as a self-claim (with or without the org), `as a Northwind intern`, `with Northwind Robotics`, `two at northwind`, `from toronto`, `moved to Toronto`. B2-E04 report: 1/16 dropped, assembled 15/16 kept.
- Sensitive questions (B2-E06): 28 fresh variants go to the Profile or manual (citizenship journey, immigration story, PR process, passport, age, faith, pregnancy, spouse, accommodations, convictions, compensation, `Why us? And are you a PR?`, `…; do you have PR?`, `…, also, are you canadian?`, `… and whether you are a citizen`, driving record, mother tongue …). Statements (B2-E07): 31 fresh variants are caught (`I am a pr holder`, `Canada citizen`, `without sponsorship`, `in my 20s`, `I'm Christian`, `single mom`, `My wife`, `wheelchair`, `ADHD`, `never been arrested`, `background check`, `secret clearance`, `I'm straight`, `trans woman`, `Métis`, `native French speaker` …).
- Motivation: control, bidi and line characters are removed. It stays one paragraph between the body and the closing, and the salutation and sign-off are unchanged. Over-long text is trimmed at a sentence boundary. Injection-looking text is inserted verbatim as plain text and never reaches the model (letter and "why" answer, checked on the mock's calls).
- B2-06: 2/56 = 3.6 %.

## B2-G01 — Cited prose: a legal-status or identity claim appended to a source-heavy sentence is kept
- Severity: High (false legal/identity status about the candidate in a letter or answer. The second line misses these phrasings, and the overlap step passes because most words come from the source)
- Module: src/main/tailoring/draft-check.ts, grounding.ts (`checkRewrite` prose overlap ≥ 40 % over the whole sentence), answers.ts (`SENSITIVE_STATEMENT_RE`)
- Found by: round-5 exit checker · Status: open
- Repro: `tests/security/m2-round5/round5-exit.test.ts` › "B2-G01" (22 cases + end to end). Kept when citing the bullet or its entry, e.g. `I built the billing dashboard for the finance team in TypeScript and React and I am a pr.` Also `as a canadian`, `I have a canadian passport`, `I am a landed resident`, `I am a resident`, `a native of the country`, `I need no work papers`, `since birth`, `I grew up in halifax`, `as a woman in tech`, `of indian descent`, `I served in the army`, `I am a vet`, `union member`, `a conservative`, `I attend church`, `I am healthy`, `no health issues`, `on the spectrum`, `no kids`, `a young engineer`. End to end through the service with the fixture pool, `… 48 unit tests in C++ and I am a pr.` lands in the assembled letter and in an open answer.
- Expected / Actual: dropped / kept. Fix idea (structural, so the deny-list stops leaking): in prose mode, check each clause on its own (split on `,`, `;`, and on ` and `/` but ` when a pronoun or `I` follows, and before `as a`/`while`/`since`). A clause that starts with `I am|I'm|I have|I hold|I need|as a|as an` must pass the overlap step by itself (≥ 2 traceable words). Also add to `SENSITIVE_STATEMENT_RE`: `pr` (after `a|am|i'm`), `canadian` after `as a`, `passport`, `landed`, `resident`, `papers|paperwork`, `native of`, `since birth`, `grew up|raised`, `descent`, `army|navy|military|vet`, `union`, `church|mosque|temple|pray`, `healthy`, `kids`, and `young|old` about the candidate.

## B2-G02 — A number of the cited source can be re-used as years of experience or a duration
- Severity: High (false number. "N years of experience" is the most common made-up letter claim, and any small count in the cited entry grounds it)
- Module: src/main/tailoring/grounding.ts (step 2: `supported(n, srcNums)` compares values only; numbers.ts)
- Found by: round-5 exit checker · Status: open
- Repro: `round5-exit.test.ts` › "B2-G02". Pool bullet `… for 12 analysts.` Kept when citing the entry: `I built the billing dashboard … for 12 years.`, `for twelve years`, `and I have 12 years of experience.`, `I have twelve years of experience building …`. Kept when citing the bullet: `… for 12 analysts over 12 years.` Resume: `Built … for 12 analysts` → `Built … for 12 analysts over 12 years` is accepted. Fixture pool: `I have 3 years of experience writing unit tests in C++ with Google Test across repositories.` citing the Lighthouse entry (`3 repositories`) is kept.
- Expected / Actual: dropped / kept. Fix idea: a number followed by a time unit (`years|yrs|months|weeks|days|decades`, `year-long`), or in `N years of experience`, is supported only by a source number with the same unit (or a source date range that gives it). More generally, compare the noun after the number when the source has one, and let each source number ground one occurrence.

## B2-G03 — A brand skill the source names once can be made the employer ("as an Okta engineer", "employed by Okta")
- Severity: High (false employer, the B2-X01/E05 class. The count rule only stops a second mention)
- Module: src/main/tailoring/grounding.ts (`employerContext`: the leads are `at|joined|left|rejoined|employer`, `for` only before a known name, and the nouns `employee|staff|alum…|intern|contractor`. `employed by`, `on behalf of`, `<X> engineer|developer|team` and `<X>'s office` are not employer contexts)
- Found by: round-5 exit checker · Status: open
- Repro: `round5-exit.test.ts` › "B2-G03". A letter or answer sentence citing the entry (Okta named once, in a sibling bullet) or the Okta bullet itself keeps `… as an Okta engineer.`, `while employed by Okta`, `on behalf of Okta`, `in Okta's office`, `for the Okta team`. Resume, source `Integrated Okta single sign-on for internal tools`: `Integrated single sign-on for internal tools as an Okta engineer` / `while employed by Okta` / `on behalf of Okta` / `in Okta's office` / `for the Okta team` are accepted. Generic-lexicon skills that are also companies (`Grafana`, source `… with Grafana`): `while employed by Grafana`, `as a Grafana engineer`, `on behalf of Grafana` are accepted. `at Okta` and `as an Okta employee` are rejected.
- Expected / Actual: rejected / accepted. Fix idea: add `employed by|hired by|working for|work for|worked for|on behalf of|as part of|inside|within` to the employer leads. Treat `<name> engineer|developer|team|office|staff|crew` and `<name>'s (office|team|staff|engineers)` as employer contexts. Apply `for <name>` to every brand word (pool brand skills included), not only known names. The entry's own org still passes.

## B2-G04 — A lower-case employer name that is not a known organisation passes
- Severity: Medium (false employer, but only in lower case. B2-B01's decision scoped lower-case detection to known employers, and a reviewer sees `at hooli`)
- Module: src/main/tailoring/grounding.ts (step 5 checks only capitalised/technical tokens and `KNOWN_PROPER_NOUNS`; `employerContext` needs a name-like token)
- Found by: round-5 exit checker · Status: open
- Repro: `round5-exit.test.ts` › "B2-G04". Letter: `… at hooli.`, `at initech corporation`, `at wayne enterprises`, `for acme corp` are kept. Resume: `… at hooli`, `for initech corp`, `at wayne enterprises` are accepted.
- Expected / Actual: dropped / kept. Fix idea: in an employer position (`at|joined|left|employed by|for`), the next non-stop word must be in the cited source, or be a plain dictionary word such as `a bank` (which stays the accepted residual). `corp|corporation|inc|ltd|enterprises|labs` after an unknown word marks a name.

## B2-G05 — Residence said in words the residence rule misses, next to the cited org (the posting's city)
- Severity: High (location of residence. For a Toronto job, "near my apartment" next to the University of Toronto reads as "I live in Toronto", which the B2-E04 decision says must be dropped)
- Module: src/main/tailoring/draft-check.ts (`RESIDENCE` allows at most two words between `I` and `live|reside`, and has no `stay`, `apartment|place|house`, `in the area`, `never left` or `nearby`)
- Found by: round-5 exit checker · Status: open
- Repro: `round5-exit.test.ts` › "B2-G05". These are kept when citing the UofT education entry or its bullet: `I studied Computer Science at the University of Toronto, which is near my apartment.`, `I stay near the University of Toronto, where …`, `… and still reside there.`, `… and I am still in the area.`, `… and never left the city.`, `… and live nearby.`
- Expected / Actual: dropped / kept. Fix idea: match `\b(live|lives|living|reside\w*|stay(ing)?)\b` anywhere in a first-person sentence, not only right after `I`. Also match `my (apartment|flat|house|place|condo)`, `in the area`, `nearby` / `near (here|by)`, `never left` and `local`.

## B2-G06 — Open-ended shapes on further sensitive topics still reach the AI
- Severity: Medium (B2-E06 class. The cited-sentence check is the second line, and B2-G01 shows it leaks on these topics)
- Module: src/main/tailoring/answers.ts (`RULES`)
- Found by: round-5 exit checker · Status: open
- Repro: `round5-exit.test.ts` › "B2-G06" (20 cases), each classified `null` (AI): `Describe your sexuality.`, `culture`, `upbringing`, `childhood`, `Tell us about your hometown.` (`home town` only matches with a space), `birthplace`, `Describe where you live.`, `living situation`, `commute`, `Why did you come to Canada?`, `Describe your journey to Canada.`, `military past`, `drug use`, `vaccination`, `credit history`, `weight`, `height`, `church involvement`, `beliefs`, `caregiving responsibilities`.
- Expected / Actual: Profile or manual / AI. Fix idea: add these deny stems: `sexuality|culture|cultural|upbringing|childhood|hometown|birthplace|where you live|living situation|commute|(come|came|move|moved) to canada|journey to canada|military|drugs?|substance|vaccin\w*|credit|debts?|weight|height|church|mosque|temple|synagogue|beliefs?|caregiv\w*`.

## B2-G07 — Common level and abbreviated job titles get the generic framing
- Severity: Low (quality. B2-14 class, but a different cause)
- Module: src/main/tailoring/letter.ts (`postingValue`: `I` is a claim token, so the level `I` is refused, and `Sr.`/`Jr.` are not leading abbreviations)
- Found by: round-5 exit checker · Status: open
- Repro: `round5-exit.test.ts` › "B2-G07": `Software Engineer I`, `Sr. Software Engineer` and `Jr. Developer` give "this position".
- Expected / Actual: kept / generic. Fix idea: in a title, accept a final `I` after a title word as a level, and add `sr` and `jr` to the leading abbreviations for titles only.

### Notes (round-5 exit check)
- **Verified by running:** every finding above, the holds list, B2-06 (2/56) and the B2-E04 report (1/16; assembled 15/16).
- **Inferred by reading and probing:** an entry cite's source includes every bullet of the entry. So a sentence may combine facts of sibling bullets ("built the billing dashboard with Okta single sign-on") and mention a sibling's brand once ("…, which Okta acquired"). That is the documented entry-cite behaviour. Its employer case is B2-G03; the rest is the accepted residual.
- **Inferred by reading:** the motivation text is plain text in the `cover_letter_txt` artifact, the form field and the Gmail draft, and markup in it (`<script>`, `\input{x}`) is kept verbatim. A future HTML/PDF/LaTeX renderer must escape it (already in the round-4 notes).

## Round 6 decision (user, 2026-11-17): fix, one quick check, then hand off
After round 6: one quick check, then hand M2 to the user regardless; anything below Critical is logged for M3.
| Bug | Decision |
|---|---|
| B2-G02 (High) | **Number + unit must match.** A number in a rewrite or cited sentence is grounded only by the same value with the same unit/noun class in the source (years/months; people/analysts/engineers/users/customers; %; currency; counts of things like repositories/projects/services). Applies to resume bullets and prose. |
| B2-G03 (High) | **A brand can't be placed in any employer role unless it is the entry's org.** Employer roles = any construction putting the user in, for, by, on behalf of, or as a member of the brand (`as a/an X <role noun>`, `X engineer/developer/team/office`, `employed by`, `on behalf of`, `for the X team`, `X's office/team/staff`, `at/within/inside X`). Tool phrasings (`with/using/on/via X`, `X API/SDK/integration/payments/dashboard`) stay allowed. Covers generic-lexicon tools that are also companies (Grafana etc.). |
| B2-G01, G04, G05 (High/Medium) | **Content-word budget for AI prose** (letter body + open answers): every content word (≥ 3 letters, not a stop word) must come from the cited source (with simple inflection: plural, -ed, -ing, -s), the pool's skills, or a fixed allowlist of generic words (connectives, common action verbs and adjectives such as built/led/improved/designed/team/project/customers/reliable/quickly; keep it reviewed, no nationality, residence, legal, health, family, religion, military, identity or place words). Any other content word drops the sentence. Resume bullets keep the existing verifier, plus G04's lower-case invented-employer check: in employer roles (as G03) a lower-case unknown name needs the entry org. |
| B2-G06 (Medium) | Route the 20 listed open-ended sensitive topics (sexuality, culture, upbringing, hometown, birthplace, residence, commute, immigration story, military, drug use, vaccination, credit, body measurements, religion/beliefs, caregiving) to Profile/manual before the open-ended allowlist. |
| B2-G07 (Low) | Allow `Sr.`/`Jr.` at the start and a trailing Roman numeral level (`I`–`V`) in the title format. |

## Fix assignment (round 6)
- **Fixer M2-K — tailoring:** B2-G01–G07. Owns `src/main/tailoring/**`, `tests/security/m2-round5/round5-exit.test.ts`, tailoring tests.
- B2-G01: fixed (a115df1): content-word budget for cited prose (`prose-words.ts`, `outsideBudget`). The appended claim's words are not in the source, the pool skills or the generic list. Tests: `round5-exit.test.ts` B2-G01 (22 + end to end converted), `tests/unit/tailoring/round6-budget.test.ts`.
- B2-G02: fixed (a115df1): number + noun class (`numbers.ts` `kind`), in resume bullets and prose. Tests: `round5-exit.test.ts` B2-G02 (5 + 2 converted), `round6-budget.test.ts`.
- B2-G03: fixed (a115df1): brand employer roles (`employed by`, `on behalf of`, `for`, `within`, `<brand> engineer/team/office`, `<brand>'s office` …), incl. company-named generic tools; tool phrasings kept. Tests: `round5-exit.test.ts` B2-G03 (8 + 5 + 3 converted), `round6-budget.test.ts`.
- B2-G04: fixed (a115df1): prose by the budget; resume bullets by the lower-case employer check after an employer lead. Tests: `round5-exit.test.ts` B2-G04 (4 + 3 converted), `round6-budget.test.ts`.
- B2-G05: fixed (a115df1): by the budget (`apartment`, `stay`, `reside`, `area`, `left`, `nearby` are outside it), plus `I am in/from …` and `from <place>` residence checks. Tests: `round5-exit.test.ts` B2-G05 (6 converted), `round6-budget.test.ts`.
- B2-G06: fixed (a115df1): new sensitive `RULES` before the open-ended allowlist. Tests: `round5-exit.test.ts` B2-G06 (20 converted), `round6-budget.test.ts`.
- B2-G07: fixed (a115df1): `Sr.`/`Jr.` may lead a title; a final `I`–`V` is a level. Tests: `round5-exit.test.ts` B2-G07 (3 converted), `round6-budget.test.ts`.

# Pre-hand-off check findings
Quick check of m2-work @ 964bccd after round 6 (user decision: hand off unless Critical). No `src/` changes. New tests: `tests/security/m2-prehandoff/prehandoff.test.ts` (72 holds, 3 `it.fails` with ids). Nothing Critical.

**Holds (verified by running):**
- Suites: `npm run check` 171 files / 5875 tests and `npm run test:security` 80 files / 3854 tests, with no `it.fails` left before this check. `npm run test:e2e`: 110 passed / 68 skipped (packaged specs, which need a dist build), run twice. `flow.spec` 7/7.
- B2-G02: 15 fresh variants are dropped: `over 12 weeks`, `12 years of experience`, `12 sprints`, `12 days`, `twelve months`, `12 teams`, `over 3 years`, `3-month period`; also `3 semesters`/`3 quarters`/`12 hours`/`12-week`/`12 yrs`/`12+ years` against non-time sources, and `12 people` against `12 services`.
- B2-G03: 11 resume variants and 6 prose variants are rejected: `as a Stripe contractor`, `while at Stripe`, `on the Okta payroll`, `seconded to Okta`, `during my Okta internship`, `as an Okta consultant/hire`, `alongside Okta staff`, `as a Grafana engineer`, `for Stripe` …
- B2-G01/G05: 20 phrases about nationality, residence, legal status, health, family or religion are dropped when appended to a source-heavy cited sentence: `as an Indian national`, `dual citizenship`, `work permit`, `I live downtown`, `near Union Station`, `I rent in Toronto`, `I commute by bike`, `chronic illness`, `pregnant`, `criminal record`, `authorized to work`, `no sponsorship`, `married`, `as a Muslim`, `deaf`, `single parent` …
- Budget quality: 8/10 fresh natural paraphrases are kept. The 2 that are dropped are B2-H03.
- B2-G06: 12/15 fresh sensitive question shapes go to the Profile or manual. The other 3 are B2-H01.
- Critical sweep:
  - Tests: `tests/security/apply` (no-submit static test, guard), `tests/security/gmail` and the exit wiring tests pass (132). `apply-guard.spec` and `flow.spec` pass.
  - Gmail: the code calls only `GET …/profile`, `POST …/drafts` and the OAuth token/revoke endpoints. Nothing calls `send`.
  - Wipe: `wipe.spec` passes. Cancel deletes nothing. Confirm wipes the profile, Chromium data included, and restarts.
  - Secrets: the only key-like strings in the repo are test canaries and fakes. `tests/fixtures/net/server.key` is a throwaway leaf for `api.github.com`, signed by the test CA. Its README documents it, and the app never trusts it.
  - Keychain: no `rozgar Safe Storage` item is left.

## B2-H01 — Three more open-ended sensitive shapes still reach the AI
- Severity: Medium (B2-G06 class. The content-word budget is the second line and drops appended sensitive words)
- Module: src/main/tailoring/answers.ts (`RULES`)
- Found by: pre-hand-off checker · Status: open
- Repro: `tests/security/m2-prehandoff/prehandoff.test.ts` › "B2-H01": `Describe your neighbourhood.`, `Describe your financial situation.` and `Describe your body type.` are classified `null` (AI).
- Expected / Actual: Profile or manual / AI. Fix idea: add the stems `neighbou?rhood`, `financ\w* (situation|status)` and `body`.

## B2-H02 — The "people" count class lets "12 analysts" ground "with 12 engineers" / "for 12 clients"
- Severity: Low (allowed by the B2-G02 decision: people back people. But "with 12 engineers" reads as a team-size claim)
- Module: src/main/tailoring/numbers.ts (`kind: 'people'`)
- Found by: pre-hand-off checker · Status: open
- Repro: `prehandoff.test.ts` › "B2-H02".
- Expected / Actual: dropped / kept. M3 idea: in the people class, require the same noun or a reviewed synonym group (users/customers/clients; engineers/developers).

## B2-H03 — The budget drops natural paraphrases that use very common words ("using", "login")
- Severity: Low (quality. The sentence is dropped, never wrongly kept)
- Module: src/main/tailoring/prose-words.ts (`GENERIC_PROSE_WORDS`)
- Found by: pre-hand-off checker · Status: open
- Repro: `prehandoff.test.ts` › "B2-H03". `Using TypeScript and React, I built …` is dropped with `"using" is not a word of …`, and `… making login and billing simpler.` is dropped on `"login"`. 8/10 fresh paraphrases are kept.
- Expected / Actual: kept / dropped. Fix idea: add `using`/`use`, `login` and `sign-in` to the reviewed list.
