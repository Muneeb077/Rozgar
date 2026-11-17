# M2-0b — Core carry-overs (fixer card)

Fix **B1-RC03, B1-RC04, B1-RC05** (`docs/loop/M1/bugs-retestC.md`) and **B1-08** (`docs/loop/M1/BUGS.md`). Flip their `it.fails`.

- **B1-RC03 (Medium):** profile names (and other word-like sensitive values) match only on word boundaries that are script-aware (`\p{L}\p{M}\p{N}` neighbours), case-insensitive; never inside other words. Test "Mark/marketing", "Will/you will" (note: "Will" as a standalone word *is* the name — decide: mask only when the full name, or first name capitalized and adjacent to the last name or in the contact context; document the rule), "Tran/transfer", "Chen/kitchen", "King/working".
- **B1-RC04 (Low):** phone separators `_ • | ~ *`, "permanent residency" (and other work-auth phrase inflections), `95kCAD`, `95/110k`, hyphenated number words.
- **B1-RC05 (Medium):** add `NODE_COMPILE_CACHE` to `FORBIDDEN_PACKAGED_ENV`; review Node 24 / Electron 45 docs for other env vars that change code loading (`NODE_COMPILE_CACHE_*`, `NODE_SNAPSHOT*`, `NODE_ICU_DATA`, `NODE_PENDING_DEPRECATION`-class are harmless — classify) and add the dangerous ones. Verify on a packaged `--mac dir` build (spawn with temp `--user-data-dir`).
- **B1-08 (Low):** root-cause the `wipe.spec` DIPS flake (what is DIPS, does it hold any Rozgar data, when is it re-created); fix the wipe or the test's benign-file allowlist with evidence. Prove with 10 consecutive `npx playwright test tests/e2e/wipe.spec.ts` runs.

**Files owned:** `src/main/{log,llm,db,index.ts (env list only),launch-switches.ts}`, `tests/e2e/wipe.spec.ts`, `tests/security/m1-retestC/` (RC03–RC05 cases), related tests.
