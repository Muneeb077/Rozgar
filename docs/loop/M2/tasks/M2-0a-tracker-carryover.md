# M2-0a — Tracker carry-overs (fixer card)

Fix **B1-RC01** and **B1-RC02** from `docs/loop/M1/bugs-retestC.md` (Medium). Flip their `it.fails` in `tests/security/m1-retestC/retestC.test.ts`.

- **B1-RC01:** during re-pack, canonicalize every cell: decode `t` the way ExcelJS does and write it back canonical (`s`, `str`, `n`, `b`, `e`, `inlineStr`); parse `<v>` for shared-string cells with ExcelJS's `parseInt` semantics and write the canonical integer; charge the budget on the canonical value. Guard and ExcelJS must agree on every cell type.
- **B1-RC02:** charge `<col min max>` spans (and any other range-shaped element ExcelJS expands: merges, validations, conditional formatting `sqref`, hyperlinks `ref`) against a single per-workbook element budget; clip or refuse per the existing rules.
- Add a differential fuzz test: random cell/col XML through the guard and through ExcelJS on the re-packed buffer → identical counts.

**Files owned:** `src/main/tracker/**`, its tests, `tests/security/m1-retestC/` (only the RC01/RC02 cases).
