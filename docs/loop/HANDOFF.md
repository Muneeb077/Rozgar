> **Superseded 2026-11-17:** M2 was resumed and handed off; see `docs/loop/M2/REPORT.md`. The text below describes the 2026-11-12 pause.

# Rozgar — Session handoff (read this first)

**Paused:** 2026-11-12, mid-M2, because the weekly usage limit was close. All agents and the hourly resume cron were stopped cleanly. Nothing is lost.

## 1. Where everything lives
| What | Where |
|---|---|
| User's folder (their branch, only they commit/push) | `/Users/muneeburrehman/Desktop/N&U Projects/Rozgar` on `integration` @ `1df8db9` "M1: core modules" (clean). Local `main` = same commit. |
| Internal M2 work branch | `m2-work` @ `e29051c`, checked out in `.claude/worktrees/m2-work` |
| Stopped agent: **M2-3 apply orchestrator** | `.claude/worktrees/agent-aa041a6e163ee6854`, branch `worktree-agent-aa041a6e163ee6854` @ `04bc251` (already merged m2-work in; last commit is a WIP fix — see §4) |
| Stopped agent: **Fixer M2-A (tailoring/scoring)** | `.claude/worktrees/agent-a32b62d11f7ab91c0`, branch `worktree-agent-a32b62d11f7ab91c0` @ `e29051c` — **no work done** (just started). Delete and relaunch fresh. |
| Plan | `~/.claude/plans/serene-wondering-duckling.md` |
| Agent rules | `docs/loop/WORKFLOW.md` (incl. Commit policy) |
| M2 cards / state / bugs | `docs/loop/M2/tasks/*.md`, `docs/loop/M2/STATE.md`, `docs/loop/M2/BUGS.md`, `docs/loop/M2/bugs-testerB.md` |
| Module notes for wiring | `docs/loop/M1/NOTES-*.md`, `docs/loop/M2/NOTES-{discovery,tailoring,gmail-keys-reauth}.md` |
| Design / security spec | `docs/SYSTEM_DESIGN.md`, `docs/SECURITY.md` |

## 2. Working agreement with the user (do not change)
- **Never push. Never commit in the user's folder.** Agents commit only on internal branches (`m<n>-work` + agent worktree branches). At milestone end: `git merge --squash m<n>-work` into the user's folder on `integration` with **no commit**; user reviews, commits, pushes. Then delete internal branches/worktrees.
- **Max 2 agents in parallel.** Builders/fixers use `isolation: "worktree"`; testers never modify `src/`.
- Loop per milestone: build → test (A functional ‖ B security) → fix (split by module) → retest → exit at 0 open Critical/High + all suites green + no flakes → hand off and **pause for user approval**.
- Windows testing skipped (code stays cross-platform).
- Usage limits interrupt agents often: **resume with SendMessage** (work is saved), don't relaunch. An hourly session-only resume cron can be re-created with CronCreate (it dies with the session).
- Packaged-app checks: spawn the binary with a temporary `--user-data-dir`; **never** Finder/`open`; delete any `rozgar Safe Storage` keychain item a run creates.
- User decisions recorded in memory (`rozgar-design-decisions`): e.g. each user on own OS account; Touch ID/password re-auth for sensitive changes; **a tailored bullet may add a pool skill only if the same entry already mentions it** (2026-11-12).

## 3. M2 progress
| Card | Status |
|---|---|
| M2-0a tracker carry-overs | ✅ merged |
| M2-0b core carry-overs | ✅ merged (B2-01 accepted risk) |
| M2-1 discovery (repos, registry, scheduler) | ✅ merged — migration `0001_m2_1_discovery` |
| M2-2 scoring, tailoring, grounding, cover letter, answers | ✅ merged — migration `0002_m2_2_tailoring` |
| M2-4 Gmail drafts, key tests, re-auth gate (+ postForm, Gmail secret names) | ✅ merged |
| **M2-3 apply orchestrator** | ⏸ **nearly done, not merged** (§4) |
| **Tester B (security) round 1** | ✅ done & merged — 11 bugs (B2-B01…B11), triaged in `BUGS.md` "Round 1 triage — Tester B findings" |
| **Fixer M2-A** (B2-B01–05, B09, B10, B2-05 test, skill-addition decision) | ⏸ **not started** — relaunch fresh |
| **Fixer M2-B** (B2-B06, B07, B08, B11 + notes; contract `gmail.disconnect.revoked`) | ⏳ queued |
| M2-5 application flow + wiring into `index.ts` + tracker → `utilityProcess` (B2-02) + E2E exit test | ⏳ queued (after M2-3 merged) |
| Tester A (functional) round 1, then retests | ⏳ after M2-5 |
| Hand-off of M2 to the user | ⏳ |

Last known suite state on `m2-work` (before Tester B's `it.fails` tests were added): `npm run check` 3,920 passed; `npm run test:security` 2,526 passed; `npm run test:e2e` 61 passed. With Tester B's tests merged: 44 expected-fail tests (open bugs) — that's intentional until Fixer M2-A/M2-B land.

Open bugs not in Tester B's list: **B2-04** (Low, closed postings — decide in M3), **B2-06** (grounding false-rejection 8.9 % — Fixer M2-A must re-measure). Deferred from M1: B1-02 pdf.js worker (M3), B1-03 canvas exclusion (M4).

## 4. Exact next steps for the next session
1. `cd "/Users/muneeburrehman/Desktop/N&U Projects/Rozgar"`; confirm `git worktree list` shows `m2-work` and the two agent worktrees.
2. **Finish M2-3:** in `.claude/worktrees/agent-aa041a6e163ee6854` the last commit `04bc251` is a WIP fix (`SUBMIT_WORDS` written as one string because the Gmail no-send scan forbids a bare `'send'` literal). Launch a fresh general-purpose agent in that worktree (or resume the old one if SendMessage still works) to: run `npm ci`, `npm run check`, `npm run test:security`, `npm run test:e2e`, fix anything red, run the packaged check from the card (`/private/tmp/rozgar-m2-3-pkg`, temp `--user-data-dir`), and write the final report per `docs/loop/M2/tasks/M2-3-apply.md`. Then merge that branch into `m2-work`, write `docs/loop/M2/NOTES-apply.md` from the report, update `STATE.md`.
3. **Fixer M2-A:** remove `.claude/worktrees/agent-a32b62d11f7ab91c0` (`git worktree remove --force …` + `git branch -D worktree-agent-a32b62d11f7ab91c0`) and launch fresh with the same brief (items in `BUGS.md` Round-1 triage table; must re-measure the false-rejection corpus and add ≥ 10 "same-entry skill addition" cases).
4. **Fixer M2-B** (gmail/reauth/discovery/settings) when a slot frees.
5. **M2-5** (card `M2-5-application-flow.md`, incl. the added B2-02 utilityProcess item) after M2-3 is merged.
6. Tester A (functional + E2E flow), retest round(s), then hand off M2 exactly like M1 (report `docs/loop/M2/REPORT.md`, squash into user's `integration`, no commit, pause).

## 5. User-side items still pending
- Create a Google Cloud Desktop OAuth client when ready (`docs/setup/GMAIL.md` in m2-work) — needed only for live Gmail draft checks.
- Optional live checks later: Adzuna `app_id`/`app_key`, Anthropic API key, `scripts/smoke/reauth.mjs` on a Mac without Touch ID.
- Optional cleanup: `rm -rf /private/tmp/rozgar-* /private/tmp/rz-*` (agent scratch builds; the assistant was not permitted to delete them).
