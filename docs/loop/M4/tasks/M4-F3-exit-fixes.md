# M4-F3 — Exit-check fixes (fixer card, round 2; user approved 2026-11-18)

Bugs: **B4-X01 (Medium)**, B4-X02, B4-X03 (see `docs/loop/M4/BUGS.md`; their regression tests exist as `it.fails` — make them pass and flip them). You are the **only agent running**: you own the full e2e suite and the packaged runs.

## Decisions (orchestrator)
- **B4-X01:** screening-answer values get the same field-level encryption as the Profile (`src/main/db/field-crypto.ts`), for **every** answer row (simpler and stronger than deciding per field). New migration `0008_m4_f3_answer_crypto` (schema change if the column type changes) plus a one-time startup step that encrypts existing plaintext rows idempotently (a row is either valid ciphertext or plaintext; never double-encrypt; never lose a row — test with a DB copy made before the change). Saved answers / answer library too if they hold the same values. In the export, answers whose source is a sensitive Profile field (contact, work authorization, sponsorship, salary, self-ID — whatever the answer's `source` / provenance marks) move to `sensitive/answers.json` and are listed in the `sensitive` index; other answers stay in place. Update SECURITY.md §4.1 / §4.12 and SECURITY-TESTS.md rows, and the export README.txt text.
- **B4-X02:** README says `security:audit` blocks moderate and above (matching the script); USER-CHECKLIST §2 distinguishes "install what it names" (LaTeX/Chrome/Ollama) from the FileVault recommendation. Also add one line to the checklist's fill step: closing the last tab closes the Rozgar browser (it reopens on the next fill).
- **B4-X03:** move (or duplicate) the "refuse e2e bundle / non-`.node` unpacked" check into `build/after-pack.cjs` so any `electron-builder` run refuses it; keep `dist-mac.mjs`'s check.

## Acceptance
`npm run check`, `npm run test:security`, `npm run security:scan`, full `npm run test:e2e`, `npm run dist:mac`, `npm run release:install-test -- --all`, `npm run release:flow-test` all green; 0 expected-fail tests left for these bugs; BUGS.md status lines updated.

**Files owned:** answer storage (`src/main/applications/**` answer repo / questions repo, wherever answers are persisted), `src/main/db/**` (schema, migration, field crypto use, export), `drizzle/**` (generated migration), wiring in `src/main/index.ts` for the one-time step only, `build/after-pack.cjs`, `scripts/release/**` (shared check only), `docs/SECURITY.md`, `docs/SECURITY-TESTS.md`, `README.md`, `docs/loop/M4/USER-CHECKLIST.md`, tests, `docs/loop/M4/BUGS.md` (status lines).
