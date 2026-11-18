# Code signing

## Today: ad hoc (default, in use)

Rozgar has no Apple Developer ID. `npm run dist:mac` signs the app **ad hoc** with the **hardened
runtime** (`build/after-pack.cjs`, after it flips the Electron fuses; SECURITY §4.4):

```sh
codesign -dv --verbose=2 Rozgar.app        # flags=0x10002(adhoc,runtime)
codesign --verify --deep --strict Rozgar.app
```

Entitlements (`build/entitlements.mac.plist`, the same set the hook uses), least privilege (B4-B07):

| Entitlement | Granted | Why |
|---|---|---|
| `allow-jit` | yes | V8 maps its code with `MAP_JIT`. Without it the app dies at start (SIGTRAP). |
| `disable-library-validation` | yes | Ad-hoc code has no Team ID. With library validation on, dyld refuses to map `Electron Framework` at start (SIGABRT: "mapping process and mapped file (non-platform) have different Team IDs"). The SQLCipher `.node` is ad-hoc code too. |
| `allow-unsigned-executable-memory` | **no** (dropped in M4-F1) | Nothing needs W+X pages without `MAP_JIT`. The packaged flow (`npm run release:flow-test`: pdf.js worker, tracker `utilityProcess`, SQLCipher, renderer, Rozgar browser) and the install test pass without it. |
| `allow-dyld-environment-variables`, `get-task-allow` | never | So `DYLD_*` injection and debugger attachment are refused. |

Evidence (2026-11-18, arm64, Electron 45, the shipped `.app` re-signed ad hoc with the hardened runtime
and each set, started from `Contents/MacOS/Rozgar` with a fresh `--user-data-dir`):
`allow-jit` + `disable-library-validation` → starts, opens the encrypted DB, loads the window, exits 0
on SIGTERM; `allow-jit` only → SIGABRT in dyld (Team ID mismatch on `Electron Framework`);
`disable-library-validation` only → SIGTRAP at start.

Integrity: only native `.node` files live outside `app.asar` (`asarUnpack: **/*.node`, smart unpack
off, B4-B08), so every JavaScript file is covered by asar integrity. The production main bundle has no
e2e test seams at all (`__ROZGAR_E2E__`, B4-B01); `dist:mac` refuses to package an `out/` built in e2e
mode and checks the built app for both.

What ad hoc means for users:
- Gatekeeper cannot verify who built it: the first launch needs **right-click → Open** once
  ([INSTALL.md](INSTALL.md)). Integrity comes from the published `SHA256SUMS` (SECURITY §4.10) and,
  once installed, from the asar integrity fuse.
- Each build has a new ad-hoc identity, so macOS asks again for the `rozgar Safe Storage` keychain item
  after an update ("Always Allow").

## Later: Developer ID + notarization (opt-in, unused)

Nothing in the repo holds a certificate, password or key. The path is driven by environment variables
read by `scripts/release/dist-mac.mjs` and electron-builder:

1. Get an Apple Developer account and a **Developer ID Application** certificate; install it in the
   login keychain of the build Mac (`security find-identity -v -p codesigning` lists it).
2. Notarization credentials, either an App Store Connect API key (preferred)
   `APPLE_API_KEY=/path/AuthKey_XXXX.p8 APPLE_API_KEY_ID=XXXX APPLE_API_ISSUER=<issuer uuid>`
   or an app-specific password `APPLE_ID=… APPLE_APP_SPECIFIC_PASSWORD=… APPLE_TEAM_ID=…`.
   Keep them outside the repo (shell profile or a password manager), never in `.env` files in it.
3. Build:

   ```sh
   ROZGAR_MAC_IDENTITY="Developer ID Application: Your Name (TEAMID)" ROZGAR_MAC_NOTARIZE=1 npm run dist:mac
   ```

   `dist-mac.mjs` then passes `-c.mac.identity=…` and `-c.mac.notarize=true` to electron-builder, which
   re-signs (after the after-pack ad-hoc signature) with `hardenedRuntime: true` and the same
   entitlements file, notarizes and staples. Without `ROZGAR_MAC_IDENTITY`, `ROZGAR_MAC_NOTARIZE` is
   ignored and the build stays ad hoc.
4. Check: `codesign -dv` shows `Authority=Developer ID Application: …` and the Team ID;
   `spctl -a -vv Rozgar.app` says `accepted, source=Notarized Developer ID`. Users then no longer need
   right-click → Open, and `disable-library-validation` can be dropped from the entitlements (every
binary then carries the same Team ID; re-check that the app still starts without it).

The fuses, hardened runtime, CSP and asar integrity stay exactly as they are in both paths.
