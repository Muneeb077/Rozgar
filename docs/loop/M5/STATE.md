# M5 state

| Card | Status |
|---|---|
| M5-0 contracts/schema | ✅ merged (b7b9d3f) — channels renamed one-dot (importPick, importCommit, alertsList, alertsDismiss) |
| M5-1 import | ✅ merged (eb317b3) — dry run: 543 boards, 2562 pages, 299 review, 370+142 off |
| M5-2 adapters | ✅ merged (e7c3d64) — user should run scripts/smoke/boards-m5.mjs; field names medium-confidence (Workable, Recruitee) |
| M5-3 watcher | ✅ merged (2938cde) — wiring combined with M5-1; check 7658, security 4653 green |
| M5-4 watchlist UI | ✅ merged (07fd4f8) — screenshots docs/loop/M5/screens/ |
| Tester A / Tester B | ✅ round 1: 20 bugs → 18 fixed, A04 wontfix, A10 deferred |
| Hand-off | ✅ 2026-12-08 — applied uncommitted to user folder |

Baseline commit 8cbb69e = user's uncommitted applications work (exclude from the hand-off diff: apply `git diff 8cbb69e..m5-work`).
