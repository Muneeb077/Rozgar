# M2 — Features: milestone report

**Status:** handed to the user on 2026-11-17 as uncommitted changes on `integration`, by the user's decision ("round 6, then hand off; below-Critical → M3"). The M2 exit flow works end to end; all suites green; **0 open Critical**. The formal "0 open High" gate was not met after 4 rounds, and the user approved two extra structural rounds (5, 6). The final quick check found no Critical and no High.

## What M2 delivers
| Area | Folder | Highlights |
|---|---|---|
| Discovery | `src/main/discovery`, `src/main/repos` | Board registry (Greenhouse/Lever/Ashby) grown from aggregators, Job Bank and the seed list; ≤ 100 new boards/run via a FIFO backlog; 30-day archive rule; 2×/day scheduler (armed only after the master resume is imported); review queue |
| Scoring + tailoring | `src/main/{scoring,tailoring,content}` | Match score on pool skills only. Resume rewrites verified per bullet: numbers and units, skills (same-entry rule), titles, credentials, scope, brands/employers, proper nouns. **Cover letter:** code-written salutation/opening/closing (strict posting-field format), AI body of *cited* sentences checked against the cited entry with a content-word budget, motivation only from `Profile.letterMotivation`. **Screening answers:** AI only for allow-listed open-ended questions, cited; sensitive topics → Profile/manual |
| Apply | `src/main/apply` | `playwright-core` driving system Chrome/Edge in a dedicated Rozgar profile; Greenhouse/Lever/Ashby fillers; resume upload only of that application's ATS-checked PDF; label matching (exact → fuzzy, blocked on different technology/number/negation); EEO default "prefer not to say"; selector-health refusal; **stop-before-submit enforced 3 ways**; confirmation detection; "Did you submit?" list; privacy-hardened browser profile (no autofill server traffic, sync, metrics, translate) |
| Application flow | `src/main/{applications,profile,sync}` | prepare → fill / Gmail draft / prepare-only → markApplied → tracker row; idempotent, crash-resumable; status monotonic; daily soft cap + per-company cooldown reserved atomically; encrypted Profile; tracker read-back on discovery/focus |
| Gmail, keys, re-auth | `src/main/{gmail,reauth,settings}` | OAuth loopback (Desktop client), `drafts.create` only, revoke on disconnect/wipe with honest `revoked` result; `secrets.test`; Touch ID / password re-auth per action kind for key changes, Gmail connect/disconnect, wipe, enabling cloud AI |
| Tracker host | `src/main/tracker` | ExcelJS moved to an Electron `utilityProcess` with per-process memory/time limits (B2-02 / B1-04 closed) |
| Wiring | `src/main/index.ts` | Every module wired; startup/shutdown/wipe order in `NOTES-wiring.md` |
| Test infrastructure | `tests/e2e/net-guard*` | One enforced no-network guard for every e2e launch (DNS, TCP, UDP, child/utility processes, Chromium and the Rozgar browser) + startup/close watchdog with diagnostics |

New runtime dependency: `playwright-core` 1.65.0 (exact pin). DB migrations: `0001_m2_1_discovery`, `0002_m2_2_tailoring`, `0003_m2_fix_b11_board_backlog`, `0004_m2_5_filled_at`. Contract changes (all orchestrator- or user-approved): discovery searches, `secrets.test`, `gmail.status`/`reconnectNeeded`, `gmail.disconnect.revoked`, `HttpClient.postForm`, Gmail secret names, `applications.pendingConfirmations` / `dismissConfirmation`, `data.wipe.gmailRevoked`, `Profile.letterMotivation`.

## Loop history
| Round | Agents | Outcome |
|---|---|---|
| Build | M2-0a/0b, M2-1/2, M2-3/4, M2-5 (2 at a time) | All cards met acceptance |
| Test 1 | Tester B (security), Tester A (functional) | 11 + 4 bugs (2 High) |
| Fix 1–2 | Fixers M2-A, B, C (job location), D, E | all fixed; retest B: 13 new (3 High) → fixed |
| Fix 3 | Fixers M2-F, G (default-deny letters) | final retest: 9 + 4 new (1 High) |
| Fix 4 | Fixers M2-H, I (user: structural fix) | exit check: 3 High |
| Fix 5 | Fixer M2-J (user: cited sentences) | exit check: 4 High |
| Fix 6 | Fixer M2-K (user: content-word budget, number units, brand roles) | quick check: **0 Critical, 0 High**; 1 Medium, 2 Low |

Usage-limit stops several times; every agent was resumed from saved state. One early e2e run reached the real internet (B2-08, read-only job-board/GitHub requests) before the guard existed; fixed and now enforced.

## Final test state (internal `m2-work`)
- `npm run check`: **5947 passed**, 3 expected-fail (the pre-hand-off check's open bugs, kept as `it.fails`)
- `npm run test:security`: **3854 passed** + the same 3 expected-fail
- `npm run test:e2e`: **110 passed**, 68 skipped (opt-in packaged specs), 2 consecutive green runs in the final check, 3 in earlier checks; `flow.spec` (M2 exit) 7/7
- Resume grounding false-rejection: 2/56 = 3.6 % (target ≤ 10 %); cited letter fixtures: 0/19 body sentences dropped; natural paraphrases 15/15 (fixer) and 8/10 (checker)

## Open items carried into M3
| Bug | Sev | Summary |
|---|---|---|
| B2-11 | Medium | Screening questions aren't read from the form before prepare (`questions: []`), so answer drafting isn't live yet — wire with the review UI |
| B2-H01 | Medium | "Describe your neighbourhood / financial situation / body type" still route to the AI (content-word budget is the second line) |
| B2-H02 | Low | People-count class is shared ("12 analysts" grounds "12 engineers") |
| B2-H03 | Low | Generic word list misses e.g. "using", "login" → some natural sentences dropped |
| B2-14 | Low | Titles with spaced dashes/commas/brackets get the generic letter opening |
| B2-15 | Low | No UI field for `letterMotivation` yet (letters have no motivation paragraph until set) |
| B2-12 | Low | Wipe result `gmailRevoked: false` isn't shown to the user yet |
| B2-04 | Low | Postings removed from a board are never closed (needs a `closed` review state) |
| B2-FA04 | Low | Rare first-window hang under heavy load; watchdog + diagnostics in place; suspect untimed `safeStorage.*Async` in `startCore` (M4) |
| B2-09 | Low | Packaged app ignores SIGTERM on macOS (M4) |
| — | — | `www.gstatic.com` requests from the Rozgar Chrome (blocked in tests; M4) · `data.export` (M3) · cover-letter PDF (M3) · 90-day artifact retention (M4) · B1-02 pdf.js worker (M3) · B1-03 canvas exclusion (M4) |

**Accepted residual risk:** grounding of AI prose is lexical. A false claim built only from the cited entry's words and neutral generic words is still possible. The M3 review screen (user sees and approves every letter/answer before fill or draft) is the backstop.

## Notes for M3 (see `NOTES-*.md` in this folder)
`NOTES-wiring.md` (startup/shutdown/wipe order, IPC surface), `NOTES-apply.md`, `NOTES-tailoring.md` (Round 4–6 structure), `NOTES-gmail-keys-reauth.md` (Touch ID stubs required in every e2e spec touching secrets/Gmail/wipe/cloud-AI), `NOTES-discovery.md`. All e2e specs must launch through `tests/e2e/net-guard.ts` (enforced by a test).

## User action items
1. Run `npm ci` after pulling (new runtime dep `playwright-core`). Google Chrome (or Edge) must be installed for filling.
2. When ready for live Gmail drafts: create a Google Cloud **Desktop** OAuth client (`docs/setup/GMAIL.md`) and enter its id/secret in Rozgar.
3. Optional live checks (never run by agents): `scripts/smoke/gmail.mjs`, Adzuna keys, Anthropic key, `scripts/smoke/reauth.mjs` on a Mac without Touch ID.
4. Optional cleanup: `rm -rf /private/tmp/rozgar-* /private/tmp/rz-*` (agent scratch builds).
