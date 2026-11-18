# M4 — Hardening & packaging

**Milestone work branch:** `m4-work` (rule 0: `git merge --ff-only m4-work`).
Read `docs/loop/WORKFLOW.md` (incl. *Commit policy*), `docs/loop/M3/REPORT.md` (open items), `docs/loop/M2/NOTES-wiring.md` (IPC surface, startup order), then your card.

**M4 exit:** every security test in SECURITY.md §5 is automated and green (locally and in CI); `npm run dist:mac` builds an ad-hoc-signed `.dmg` with a checksum file; the app installed from that `.dmg` passes a packaged discovery → prepare → approve → fill session against mocks (no real network); 0 open Critical/High; all suites green. The real-world session (real sources, real Greenhouse form up to Submit) is a checklist the **user** runs.

## User decisions for M4 (2026-11-17)
- **LaTeX: Tectonic is NOT bundled.** The app uses the user's TeX install (pdflatex first, else a Tectonic the user installed) and shows a clear readiness notice when neither exists. Docs that say "bundled Tectonic" are updated to match.
- **Signing: ad-hoc** (no Apple Developer ID). Keep a documented, unused Developer-ID + notarization path for later. First launch = right-click → Open once.
- **No screen capture:** Rozgar never screenshots forms it fills (none today; M4-1 adds a static test). Agents never use macOS `screencapture` or ask for Screen Recording permission.
- **CI: GitHub Actions** on macOS (check, security, `npm audit`, Electronegativity, build) **plus** the same checks as local npm scripts. CI only runs when the user pushes; agents never push.

| Card | Wave | Depends on |
|---|---|---|
| [M4-1 Main-side hardening & carry-overs](M4-1-hardening.md) | A | — |
| [M4-2 Packaging: .dmg, ad-hoc signing, checksums, install test](M4-2-packaging.md) | A | — |
| [M4-3 Security test plan complete + CI](M4-3-security-ci.md) | B | A merged |
| [M4-4 Packaged release flow, startup hang, docs](M4-4-release-flow.md) | B | A merged |

## Contract changes pre-approved for M4 (orchestrator)
Only these; anything else → stop and report.
- `SettingsSchema` gains `data: { artifactRetentionDays: int 7..3650, default 90 }` (`.prefault({})`), and `SettingsPatchSchema` accepts `data` (M4-1).
- `SettingsViewSchema.status` gains `secretsLastUsed: record(SecretName, IsoDateTime | null)` and `tracker: { lastSyncedAt: IsoDateTime | null }` (M4-1; B3-05 / B3-06).
- Any new DB column → `schema.ts` + generated migration `0008_m4_<card>_<short>`, listed in the final report.

## Shared rules (all M4 cards)
- Same as M3: own folder per module, injected Electron APIs, no real network in tests, no secrets in repo, pin new deps exactly and justify, all three suites green, every e2e spec launches through `tests/e2e/net-guard.ts` (enforced), Touch ID stubbed in every spec that touches secrets/Gmail/wipe/cloud AI/export.
- **Packaged runs:** never launch via Finder or `open`; launch the binary inside `Rozgar.app/Contents/MacOS/` through the net-guarded harness. Delete the `rozgar Safe Storage` keychain item **before and after** each packaged run (`security delete-generic-password -s "rozgar Safe Storage"`; ignore "not found"). Build/install into a private temp dir, never `/Applications`. Detach any mounted `.dmg`.
- **Only one agent runs the full e2e suite at a time.** This wave: **M4-2 owns full e2e in wave A**, **M4-4 owns it in wave B**; the other card runs only its own specs with `--workers=1`.
- `npm audit` and `npm ci` are the only commands allowed to reach the network (the npm registry); no test may.
- **Never click Submit/Apply, never send email.** Never weaken a hardening flag, CSP, fuse, or the net guard to make a test pass — report instead.
- `src/main/index.ts`: only the wiring block of the module your card owns (M4-2 additionally owns the process-signal / quit block).
