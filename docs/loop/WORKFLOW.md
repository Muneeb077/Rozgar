# Rozgar — Agent Workflow Rules

Every agent (builder, tester, fixer) reads this file first. The design lives in
[../SYSTEM_DESIGN.md](../SYSTEM_DESIGN.md) and [../SECURITY.md](../SECURITY.md); they are the spec.

## Loop (per milestone)
PLAN (task cards) → BUILD (≤2 builders, worktrees) → MERGE into `integration` → TEST (≤2 testers)
→ FIX (≤2 fixers, by module) → RETEST → exit when acceptance criteria pass, 0 open Critical/High bugs,
`npm run check` green. Max 4 fix rounds, then escalate to the user. Milestone ends with a user review.

## Roles
- **Builder:** implement exactly one task card in its own worktree/branch. Touch only the card's *Files owned*. Add unit tests. Finish only when `npm run check` passes. Commit on your branch.
- **Tester:** do **not** modify `src/`. Run all suites, write new adversarial / e2e tests under `tests/`, review code against the spec and the card's acceptance criteria. Record each bug in `docs/loop/M<n>/BUGS.md`.
- **Fixer:** take one bug cluster. First write a failing regression test that reproduces the bug, then fix it, then confirm the test passes and `npm run check` is green. Mark the bug `fixed` in BUGS.md with the commit hash.

## Commit policy (from M1)
- The user commits and pushes everything themselves. Agent commits exist **only** on temporary internal branches.
- Each milestone has an internal work branch `m<n>-work`, checked out by the orchestrator in `.claude/worktrees/m<n>-work`. Agents branch from it and the orchestrator merges their branches into it.
- At milestone end the orchestrator applies `m<n>-work` to the user's folder on `integration` as **uncommitted** changes (`git merge --squash`, no commit), then deletes the internal branches. The user reviews, commits, and pushes.
- Agents never commit to `integration` or `main`, and never touch the user's main folder.

## Hard rules (all agents)
0. **First command in a worktree:** `git merge --ff-only <milestone work branch>` — the branch named in your task card (e.g. `m1-work`). Worktrees may start from `main`. If it fails, stop and report. Then `npm ci`.
1. **Never `git push`**, never change `main`, never rewrite history (`reset --hard`, `rebase` of shared branches, `push --force`).
2. Commit messages: imperative summary line, then a blank line and `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` (or the model line the orchestrator gives you).
3. **Contracts in `src/shared/contracts/` are frozen.** If you need a change, stop and report it in your final message — the orchestrator decides.
4. **Tests never touch the real internet**, Gmail, Anthropic, or real job sites. Use recorded fixtures in `tests/fixtures/` and mock providers. Live checks only go in `scripts/smoke/` (opt-in, never run by agents).
5. **No secrets** in code, fixtures, logs, or commits. No real personal data in fixtures except the master resume path referenced by the card.
6. Automation code must **never click a Submit/Apply button or send email**. Gmail code may only call `drafts.create`.
7. Pin exact dependency versions (`--save-exact`). Prefer few, well-known dependencies; justify any new one in your final message.
8. Code must be cross-platform (macOS + Windows): use `path`, no shell-specific commands in app code, no hard-coded `/` paths.
9. **No screen capture.** Never run macOS `screencapture`, never request Screen Recording permission, never record the user's screen. Rozgar itself takes no screenshots of forms or pages (user decision 2026-11-17). Playwright test screenshots of the app's own test windows into `docs/loop/` or `test-results/` are allowed.
10. Final message: what you built/found, files changed, test results (paste the summary), anything you could not finish, any contract change requests.

## Commands
- `npm run check` — typecheck + lint + unit tests (Vitest)
- `npm run test:e2e` — Playwright for Electron (local mock pages only)
- `npm run test:security` — security test suite (grows over milestones)
- `npm run dev` — run the app

## Bug ledger format (`docs/loop/M<n>/BUGS.md`)
```
## B<n>-<seq> — <title>
- Severity: Critical | High | Medium | Low
- Module: <folder, e.g. src/main/sources>
- Found by: <tester id>  · Status: open | fixed (<commit>) | wontfix (<reason>)
- Repro: <steps or failing test path>
- Expected / Actual: ...
```
Severity guide: **Critical** = data loss, security/privacy breach, auto-submit/send, crash on start.
**High** = acceptance criterion fails or a core flow is broken. **Medium** = wrong behavior with a workaround.
**Low** = cosmetic, minor polish.
