# M4-3 — Security test plan complete + CI (builder card, wave B)

**Spec:** SECURITY §5 (every row), §4.10, §4.11, §4.12 (export/wipe); user decision: GitHub Actions + local scripts. Runs after wave A is merged. **Does not run the full e2e suite** (M4-4 owns it) — targeted specs with `--workers=1` only.

## Deliverables
1. **Traceability:** `docs/SECURITY-TESTS.md` — for every §5 row and every §4 control, the test file(s) that prove it, how to run them, and status. Gaps found → write the test. Update SECURITY.md §5 so it matches reality (incl. "Tectonic not bundled", ad-hoc signing).
2. **Electronegativity** (pin exactly, dev dep; justify) run offline on the source + built output: `npm run security:scan`, failing on any finding not in a reviewed allowlist `security/electronegativity-allow.json` (each entry with a reason).
3. **`npm audit`:** `npm run security:audit` = `npm audit --omit=dev --audit-level=moderate` (production deps) plus a separate report for dev deps; an allowlist `security/audit-allow.json` (advisory id + reason + expiry date) — expired entries fail. This script is the only one that touches the network (npm registry); it is **not** part of `test:security`.
4. **The §5 "manual" row, automated** (integration tests on a real temp profile, mocks only): (a) the DB file can't be opened without the key and contains no plaintext PII (grep the raw bytes for the fixture's name/email/phone); (b) after a full mocked flow, log files contain no fixture PII, tokens or keys; (c) `Tracker.xlsx` contains only the allowed columns (SECURITY §4.3) and no other PII.
5. **Export / wipe (SECURITY §4.12):** export file is owner-only (`0600`), written only to the user-chosen path, contains exactly the documented contents, requires re-auth (existing), and sensitive fields are marked; wipe removes DB, artifacts, logs, settings, keychain item(s), and Gmail token (revocation attempted, result reported), leaving no Rozgar file under userData — tested with a temp userData and an injected keychain; a packaged variant opt-in.
6. **CI:** `.github/workflows/ci.yml` on `macos-latest` (or pinned macOS), Node version from `package.json` `engines` / `.nvmrc`: `npm ci`, `npm run check`, `npm run test:security`, `npm run security:scan`, `npm run security:audit`, `npm run build`; e2e as a separate job (Chrome present on the runner; net guard enforced). Actions pinned to full commit SHAs; `permissions: contents: read`; no secrets used. A test asserts these properties of the workflow file. **Do not push.**

## Acceptance
- Every §5 row green locally; `security:scan` and `security:audit` pass (or allowlisted with reasons); workflow-file test green.
- `npm run check` and `npm run test:security` green.

**Files owned:** `docs/SECURITY.md`, `docs/SECURITY-TESTS.md` (new), `security/**` (new allowlists), `.github/**` (new), `scripts/security/**` (new), `package.json` (scripts + the one dev dep), `package-lock.json`, `tests/security/m4-3/**`, `tests/integration/m4-3/**`, `tests/e2e/m4-3-*.spec.ts`.
**Not yours:** `src/**` — if a test finds a real bug in `src/`, record it in `docs/loop/M4/BUGS.md` (as `B4-<seq>`, with an `it.fails` regression test) and report; don't fix it.

## Added after wave A (orchestrator)
- **Net-guard enforcement test:** `tests/security/m2-retestB/e2e-net-guard.test.ts` — add `m4-2-install.spec.ts` to `UNGUARDED_LAUNCHERS` (fused builds refuse the guard's switches; that spec watches sockets with `lsof` instead), and make the detector also catch `ROZGAR_INSTALLED_APP` launches and Electron-as-Node launches via `node_modules/electron/path.txt`, so a future spec can't slip past. You may edit that file (stricter only).
- `docs/SECURITY.md` §4.8 line "Tectonic's package bundle is pre-fetched once at setup" → replace with the no-bundle decision. Also document in §4.10 the ad-hoc signing, `SHA256SUMS`, and that packaged network checks are detection (`lsof`), not prevention.
