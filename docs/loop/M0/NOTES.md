# M0 builder notes

## Versions (pinned exactly)
Runtime deps: zod 4.6.7, drizzle-orm 0.45.4.
Dev deps: electron 45.3.0, electron-vite 6.0.0, vite 8.3.7, react / react-dom 19.3.1, @types/react / @types/react-dom 19.3.0,
typescript 6.0.3, drizzle-kit 0.31.11, vitest 5.1.0, @playwright/test 1.65.0, eslint 10.14.0, @eslint/js 10.0.1,
typescript-eslint 8.72.2, eslint-plugin-react-hooks 7.1.1, electron-builder 26.18.0, @types/node 24.19.2, globals 17.14.0.

- **TypeScript 6.0.3, not 7.0.2.** typescript-eslint 8.72.2 has the peer range `typescript >=4.8.4 <6.1.0`.
- **@types/node 24.x**, because vitest 5 has the peer range `@types/node ^22 || >=24`.
- **Node 23 engine warnings.** vitest 5.1 and eslint 10 list `^22 || >=24` in `engines`, so npm prints EBADENGINE on Node 23.11. Everything works on Node 23. Node 22 LTS or 24 is recommended.
- **No `@vitejs/plugin-react`.** Vite 8 (oxc) compiles TSX with the automatic runtime from `tsconfig.web.json`. The cost is no React Fast Refresh in dev; HMR does a full reload instead.
- `npm audit` reports 19 moderate advisories. All are dev-only and transitive: the old esbuild under drizzle-kit's `@esbuild-kit/*`, and minimatch under electron-builder. None of them ship in the app.

## Design decisions in the contracts
- Every contract is a zod schema plus an inferred type. Timestamps are ISO strings.
- `JobSource.normalize` returns `Job`, which is pure and has no DB ids. The stored form is `JobRecord` = `Job` + `id`, `companyId`, `dedupeHash`, `reviewState`, `discoveredAt`.
- `HttpClient` has `getText` in addition to `getJson`/`postJson`, because the Job Bank source is CSV.
- `LlmRequest` has an optional `signal`.
- Added `settings.ts` (Settings, SettingsPatch, SettingsView, SecretName). `settings.get` returns which secrets are *configured* (booleans only), so `secrets.*` stays write-only.
- `ipc-channels.ts` holds the channel-name allowlist and the error envelope with no dependencies. The sandboxed preload imports only this file, so zod is not bundled into it. `ipc.ts` has `channels` and uses `satisfies Record<IpcChannelName, ChannelDef>` so the two can't drift.
- The router returns `IpcResult` (`{ok:true,data}` or `{ok:false,error:{code,message,issues?}}`). The preload unwraps it and rejects with `Error("RozgarIpcError:<CODE>:<msg>")`. `parseIpcError()` recovers the code.

## Known limitations
- `npm run dist:mac` fails when the repo path contains shell-special characters: electron-builder refuses an output dir under `N&U Projects`. Packaging into a clean path works: `-c.directories.output=/some/path`. I checked this locally (`--mac dir --arm64`); the packaged app boots and `ping` works.
- The e2e suite uses `--user-data-dir=<tmp>` so it doesn't collide with the single-instance lock of a running copy.
