# M1-1 Security core: builder notes

## Native module ABI (`better-sqlite3-multiple-ciphers`)
**Choice: Node-API prebuilds. No rebuild step.**
`better-sqlite3-multiple-ciphers@13.0.3` is built on `node-addon-api` (Node-API). Node-API is ABI-stable across
Node and Electron. The package also ships prebuilt `.node` files for darwin-arm64/x64, win32-x64/arm64 and
linux. It has no install script and no `node-gyp` step. The same binary loads in:
- Vitest under Node 23 (ABI 131), so `npm run check` opens real encrypted databases;
- Electron 45 (Node 24.22, ABI 150) in `npm run dev`, the e2e suite and the packaged app.

I checked both runtimes directly before writing any code: create a SQLCipher database, then fail to open it with the wrong key or no key.
So `@electron/rebuild` / `electron-builder install-app-deps` aren't needed, and `npmRebuild: false` stays.
electron-builder unpacks the module from the asar (the `.node` files force smart-unpack). `electron-builder.yml` drops its
C sources, `deps/` (13 MB), node-addon-api and the Linux / win-arm64 prebuilds from the package.

## `better-sqlite3` alias
`drizzle-orm/better-sqlite3` does `import Client from "better-sqlite3"`. That name is aliased to
`better-sqlite3-multiple-ciphers` in three places, so the unencrypted driver is never installed:
- `electron.vite.config.ts`: `resolve.alias`. `drizzle-orm` is bundled into `out/main` (`externalizeDeps.exclude`) so the
  alias applies to it. It is therefore also excluded from the packaged `node_modules`.
- `vitest.config.ts`: the same alias, plus `server.deps.inline` for the drizzle driver file.
- `tsconfig.base.json` `paths`: types for both names. The package's `exports` has no `types` entry.
`tests/security/supply-chain.test.ts` asserts that `node_modules/better-sqlite3` isn't in the lockfile.

## Encrypted DB
- File `userData/data/rozgar.db` (+ WAL/SHM). The key is 32 random bytes, stored only as `userData/db.key.enc`
  (`safeStorage`-wrapped hex).
- `PRAGMA cipher='sqlcipher'; legacy=4; key="x'<hex>'"`: a raw key, so no passphrase KDF runs. Then a read of `sqlite_master`
  forces decryption. A wrong key throws `DatabaseOpenError('wrong_key')` before migrations run.
- `journal_mode=WAL`, `foreign_keys=ON`, `secure_delete=ON`, `busy_timeout=5000`.
- If the DB exists but `db.key.enc` is missing, the app refuses to start (`key_missing`) instead of creating a new key.
- Migrations: `npm run db:generate` (drizzle-kit, `drizzle.config.ts` now writes to `src/main/db/migrations`). The
  `rozgar:copy-migrations` build plugin copies them to `out/main/migrations`. `drizzle-orm`'s migrator applies them on startup
  (`__drizzle_migrations`).
- Field encryption: `field.key.enc` (second wrapped key), AES-256-GCM, blob = `v1 | iv12 | tag16 | ct`. The
  profile field name is used as AAD.

## Keychain in tests
- Unit tests use a fake `KeyWrapper` (`tests/helpers/security-core.ts`): real AES with a per-instance OS key.
- Unpackaged e2e passes `--use-mock-keychain` (`tests/e2e/launch-args.ts`), so the login keychain is never touched.
- The **packaged** app refuses `--use-mock-keychain`, `--remote-debugging-port` and `--remote-debugging-pipe` (exit 1). These
  switches would let another local process swap in a fixed key or drive the renderer over CDP. As a result,
  `packaged.spec.ts` uses the real keychain. It creates the item `rozgar Safe Storage` and deletes it afterwards if the
  item did not exist before the run. Otherwise a rebuilt app with a new ad-hoc signature would show a keychain prompt.

## Packaged switch allowlist (B1-RB06)
A packaged build starts only if every switch-like argument in `process.argv` is on the allowlist in
`src/main/launch-switches.ts`; anything else prints `Rozgar: refusing to start with --<name> …` (name only, no value)
and exits 1 before the core opens. The old denylist stays as a second check on Chromium's parsed command line
(`app.commandLine.hasSwitch`). Unpackaged runs (dev, e2e) are not checked.

**Allowed** (each pattern matches the whole argument):
| Argument | Who passes it |
|---|---|
| `-psn_<n>_<n>` | macOS LaunchServices (Finder/Dock) process serial number. Modern macOS no longer passes it, but older versions and some launch paths still do. |
| `--user-data-dir=<path>` (non-empty) | The packaged e2e harness (an isolated profile). Only relocates the 0700 profile; its keys stay wrapped by the OS keychain. |
| `--updated` | electron-builder's NSIS installer when it restarts the app after an update (future auto-update). |
| positional arguments (no `-` prefix; on Windows also no `/` prefix) | Inert for Chromium and Rozgar; e.g. a file dropped on the Windows icon. |

**What launchers pass**, checked/researched:
- **Finder / Dock / `open -n Rozgar.app`** (macOS 27): no arguments. Verified on the fused `--mac dir` build:
  `ps -o args=` shows only the executable path, and the app started (`database opened`, `renderer loaded`).
- **Login items / "Reopen windows"**: LaunchServices, same as Finder (nothing, or `-psn_*` on old macOS).
- **Windows Start menu / desktop shortcut / NSIS "Run after finish"**: the `.lnk` that electron-builder creates has no
  arguments; after an update the installer adds `--updated`. Squirrel (`--squirrel-*`) is not used.
- **Electron itself**: `app.relaunch()` (used by the wipe) re-launches with the original argv, so whatever passed the check
  passes again. The relauncher helper runs as `--type=relauncher` and never reaches main's JS. Helper processes (GPU,
  renderer, utility) get Chromium's internal switches, but they don't run `src/main`; the check only sees the browser
  process's own argv.
- Xcode-only arguments (`-NSDocumentRevisionsDebugMode YES`, `-ApplePersistenceIgnoreState YES`) are not passed by a
  normal launch and are refused.

**How a switch is recognised** (Chromium's `base::CommandLine`, made stricter): any argument starting with `-` (Chromium
takes `--x` and `-x` everywhere) and, on Windows, `/` (Chromium takes `/x` there; switch names are also lower-cased
there, so the allowlist compares exact spellings and refuses every other casing). After a bare `--` Chromium stops
parsing switches, but Electron's Node option filter may not, so the bare `--` itself is refused and later dash-arguments
are checked too. Refused examples (tested in `tests/security/launch-switches.test.ts` and on the packaged build):
`--gpu-launcher=…`, `--disable-gpu-sandbox`, `--in-process-gpu`, `--single-process`, `--*-cmd-prefix`,
`--browser-subprocess-path`, `--allow-file-access-from-files`, `--inspect=…`, `-e`, `--NO-SANDBOX`, `--no_sandbox`,
`--ignore-certificate-errors`, `--log-net-log=…`, `--enable-logging`, `--`.

## Fuses / packaged check
`build/after-pack.cjs` flips the fuses with `@electron/fuses` and re-applies the ad-hoc macOS signature. It sets the six
SECURITY §4.4 fuses, plus `GrantFileProtocolExtraPrivileges` off: the app serves `app://`, never `file://`.
```
npm run build
npx electron-builder --mac dir --arm64 -c.directories.output=/private/tmp/rozgar-m1-1-pkg
npx @electron/fuses read --app /private/tmp/rozgar-m1-1-pkg/mac-arm64/Rozgar.app
ROZGAR_PACKAGED_EXE=/private/tmp/rozgar-m1-1-pkg/mac-arm64/Rozgar.app/Contents/MacOS/Rozgar npx playwright test packaged
```
The fused build can't be driven by Playwright: `_electron.launch` needs `--inspect`, and CDP is refused. So the spec spawns
the binary and checks it from outside. It reads the log ("database opened", "renderer loaded" with origin `app://rozgar`),
checks that the DB is encrypted, the files are 0600, `--inspect` / `NODE_OPTIONS` / `ELECTRON_RUN_AS_NODE` are ignored and the
forbidden switches are refused. It also confirms that a tampered `app.asar` aborts with "Integrity check failed". The M0
B0-B02 DevTools/menu check needs main-process access, so it is skipped there.
`@electron/fuses` 1.8.0 (the version electron-builder 26 uses) prints `undefined is Enabled` for Electron 45's newest fuse
(WasmTrapHandlers), which it doesn't know by name. That line is cosmetic.

## File permissions
`process.umask(0o077)` at main startup, plus explicit 0700 dirs and 0600 files on POSIX (`src/main/paths.ts`). On Windows
these are deliberate no-ops: `chmod` only toggles read-only there, and `%APPDATA%` inherits the profile's user-only ACL.
Writes of key/secrets files are atomic (temp file + fsync + rename).

## Packaged environment and signature (round 3, B1-RB2-05)
- `build/after-pack.cjs` re-signs the macOS app ad hoc with `--options runtime` (hardened runtime) and the entitlements
  `allow-jit`, `allow-unsigned-executable-memory`, `disable-library-validation` (ad-hoc code has no Team ID).
  `allow-dyld-environment-variables` is not granted, so dyld ignores `DYLD_INSERT_LIBRARIES` & co. Verified on a
  `--mac dir` build: `codesign -dv` → `flags=0x10002(adhoc,runtime)` for the app and every helper; a constructor dylib
  injected with `DYLD_INSERT_LIBRARIES` never runs and the app starts normally. A real Developer ID signature later must
  keep `hardenedRuntime: true` and the same entitlements.
- A packaged build refuses to start (exit 1, "refusing to start with the X environment variable set") when any of
  `FORBIDDEN_PACKAGED_ENV` (`src/main/launch-switches.ts`) is set: `ELECTRON_ENABLE_LOGGING`, `ELECTRON_LOG_FILE`,
  `ELECTRON_ENABLE_STACK_DUMPING`, `ELECTRON_DEBUG_NOTIFICATIONS`, `ELECTRON_DEFAULT_ERROR_MODE`, `NODE_V8_COVERAGE`,
  `NODE_DEBUG`, `NODE_DEBUG_NATIVE`, `NODE_REDIRECT_WARNINGS`, `NODE_TLS_REJECT_UNAUTHORIZED`, `NODE_PATH`,
  `SSLKEYLOGFILE`. Chromium/Node act on these before app code runs (the log file is opened, coverage is armed), so they
  cannot be cleared in time; refusing is the env form of the switch allowlist. `NODE_V8_COVERAGE` collection is stopped
  before exit, so no dump is written. Chromium may still create an empty `ELECTRON_LOG_FILE` before the refusal.
  `NODE_OPTIONS`, `ELECTRON_RUN_AS_NODE`, `NODE_EXTRA_CA_CERTS` stay ignored (fuses), not refused.

## Code-loading environment variables (M2-0b, B1-RC05)
- Added to `FORBIDDEN_PACKAGED_ENV`: `NODE_COMPILE_CACHE` (main's V8 code cache in a directory the environment picks),
  `ELECTRON_LOG_ASAR_READS` (logs every app.asar read to `$TMPDIR/app-access-log.txt`, mode 0644) and
  `ELECTRON_DISABLE_SANDBOX` (Electron turns it into `--no-sandbox`, which the switch check already refused).
- Method: I took every `NODE_*` / `ELECTRON_*` / `OPENSSL_*` / `SSL_*` / `UV_*` / `CHROME_*` name in Electron 45's framework
  binary and launched each one alone on the fused `--mac dir` build, with a temp `--user-data-dir` and a temp `TMPDIR`.
  `REVIEWED_HARMLESS_PACKAGED_ENV` (`src/main/launch-switches.ts`) lists the harmless ones with the reason for each.
  `tests/e2e/m2-0b-packaged-env.spec.ts` launches each harmless one and each of the three refused ones.
- **Residual risk (needs an Electron fuse; app code can't fix it):** `NODE_DEBUG_NATIVE=COMPILE_CACHE` shows that Node looks up a
  cache entry for `out/main/index.js` and its whole static ESM import graph *before* index.js runs the refusal. With the
  refusal in place no entry is ever written, because Node writes the cache only at a normal exit. But if someone who controls
  the user's launch environment crafts and plants an entry beforehand, Node still reads it. Electron 45 has no fuse for this.
  Raise it upstream, or revisit when a fuse exists.
