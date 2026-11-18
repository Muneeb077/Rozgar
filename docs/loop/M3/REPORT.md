# M3 — UI & integration: milestone report

**Status:** exit criteria met — 0 open Critical/High; all suites green; no flakes in the final runs. Handed to the user on 2026-11-17 as uncommitted changes on `integration` (on top of the user's M2 commit `f4655ca`).

## What M3 delivers
| Area | Where | Highlights |
|---|---|---|
| UI foundation | `src/renderer/src/ui/`, `App.tsx`, `routes.tsx` | "Lake ink" design system (light/dark, system fonts, CSP-safe), typed IPC client (`call` / `useIpc` / `useAction`), route table, keyboard shortcuts, notice bar, unsaved-changes guard (also on window close / quit) |
| Review queue | `screens/review/` | Filters, sort, job detail (plain text only), match ruler, French / closed badges, discovery controls, explains unscored postings (no AI set up) |
| Application review | `screens/application/` | Prepare with live steps + Cancel; resume diff (Kept / Reworded / Reverted / Added / Moved / Left out); ATS report; **Open resume / cover-letter PDF**; cover letter with code-written framing, body sentences showing their cited entry, own-words edits labelled; answers with sources (Profile / saved / AI cited / for you) and option pickers; **approve per version**; Fill / Gmail draft / Open posting; fill results; "Did you submit?"; "Preview what is sent to the AI" |
| Applications list | `screens/applications/` | Grouped by status, awaiting-approval badges, tracker IDs, "Did you submit?" prompts, refreshes on focus / after syncs |
| Content & profile | `screens/content/`, `screens/profile/` | `.tex` import, pool browser/editor with lock, GitHub / portfolio / text-file imports marked untrusted; full profile incl. encrypted fields and the cover-letter motivation paragraph |
| Settings | `screens/settings/` | Sources & filters, AI (local-only / Claude with data-terms dialog + re-auth, Ollama status), API keys & connections (write-only, test, re-auth), Gmail, tracker folder, AI usage, export (re-auth) and wipe |
| First-run setup | `screens/onboarding/` | Six resumable, skippable steps → first review queue; readiness notices for missing LaTeX / Chrome / Ollama |
| Main-side | `src/main/{applications,app-notices,readiness,sources/questions,resume,tailoring,…}` | **Approval gate** (fill + Gmail draft refused unless the current version is approved), screening-question capture (Greenhouse / Ashby / Lever), cover-letter PDF, closed postings, app notices, data export, pdf.js worker, citations to the UI, prepare progress + cancel, profile→form option mapping, `openArtifact` |

**Contracts added (all approved):** `applications.approve` / `prepareStatus` / `cancelPrepare` / `openArtifact`; `Application.revision` / `approvedRevision`; `PreparedApplication.questions` / `letterSentences`; answer `sentences`; issue `area`; `JobReviewState 'closed'`; `app.notices` / `dismissNotice`; `ai.ollamaStatus`; `Profile.letterMotivation` (M2). **Migrations:** `0005_m3_0a_questions`, `0006_m3_0b_approval_notices`, `0007_m3_0c_citations`. **New dev deps (exact pins):** `@testing-library/react` 16.3.3, `@testing-library/dom` 10.4.2, `jsdom` 30.1.3, `axe-core` 4.14.0. No new runtime deps.

## User decisions during M3
- Job city allowed in letters only when referring to the role (M2, kept).
- Export requires Touch ID / password (2026-11-17).
- (Orchestrator decisions, recorded in `BUGS.md`): user edits are their own text and aren't re-checked; no PDF preview inside the app (open in the OS viewer instead); no per-task AI "effort" setting.

## Loop history
| Round | Agents | Outcome |
|---|---|---|
| Build | M3-0a, 0b, 0c, 1, 2, 3, 4, 5 + fixer B3-03/04 (≤ 2 at a time) | all cards met acceptance |
| Test 1 | Tester B (security) ‖ Tester A (functional, sole full-e2e runner) | 5 (1 High) + 13 (0 High) |
| Fix 1–2 | Fixers M3-F1, F2, F3 | all fixed except B3-A04 (deferred) |
| Exit check | combined tester | 0 Critical/High; 2 Low; one flaky unit test → fixed by the orchestrator (B3-X01) |

## Final test state (internal `m3-work` @ 53422ec)
- `npm run check`: **6631 passed**, 0 expected-fail
- `npm run test:security`: **4177 passed**
- `npm run test:e2e`: **189 passed**, 68 skipped (opt-in packaged specs); every launch through the enforced no-network guard
- Accessibility: axe 0 violations (light + dark, 1024×700) on every screen; no CSP violations

## Open items carried into M4
| Bug | Sev | Summary |
|---|---|---|
| B3-X02 | Low | Applications list / tracker read-back can lag more than the checklist's "about 30 s" (a focus within 30 s of the last sync is skipped) — switch away and back |
| B3-09 | Low | A resume PDF that failed the ATS check can't be opened for viewing (uploading stays refused) |
| B3-A04 | Low | A scheduled catch-up search can run before setup is finished |
| B3-05 / B3-06 | Low | No "last used" time per key; no tracker "last synced" time |
| B2-FA04 | Low | Rare startup hang; reproduced only when two full e2e suites run at once; watchdog + diagnostics in place |
| — | — | From M2: B2-09 SIGTERM, `www.gstatic.com` requests from the Rozgar Chrome, 90-day artifact retention, B1-03 canvas exclusion |
| — | cosmetic | AI preview dialog title vs button wording; import-result wording vs checklist §1 |

## User action items
1. Run `npm ci` (new dev deps), then `npm run dev`. Follow `docs/setup/FIRST-RUN.md`.
2. Go through `docs/loop/M3/USER-CHECKLIST.md` with your own resume — especially reading every letter and answer before approving.
3. Prerequisites: a LaTeX engine (pdflatex or Tectonic), Google Chrome or Edge, and either Ollama with a model or an Anthropic API key.
