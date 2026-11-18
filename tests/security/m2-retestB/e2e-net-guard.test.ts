/**
 * B2-08 (M2 retest, Tester B): the e2e no-network guard is used by every e2e spec, and the Node-side
 * preload refuses and records what it must. Provoked attempts use only TEST-NET addresses (RFC 5737)
 * and the reserved `.invalid` TLD (RFC 6761), so even a broken guard reaches no real host.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..', '..');
const e2e = join(root, 'tests', 'e2e');
const PRELOAD = join(e2e, 'net-guard', 'preload.cjs');
const specs = readdirSync(e2e).filter((f) => f.endsWith('.spec.ts'));
const src = (f: string) => readFileSync(join(e2e, f), 'utf8');
/** Source without comments (headers may mention `_electron` in prose). */
const code = (f: string) =>
  src(f)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

/**
 * Specs that start an app binary *outside* Playwright's `_electron` (the guard cannot wrap those), with
 * the reason. Packaged builds are fused and refuse NODE_OPTIONS and the proxy / host-resolver switches.
 */
const UNGUARDED_LAUNCHERS: Record<string, string> = {
  'packaged.spec.ts': 'packaged build (opt-in: ROZGAR_PACKAGED_EXE)',
  'm1-retestB-packaged.spec.ts': 'packaged build (opt-in: ROZGAR_PACKAGED_EXE)',
  'm1-retestB2-packaged.spec.ts': 'packaged build (opt-in: ROZGAR_PACKAGED_EXE)',
  'm2-0b-packaged-env.spec.ts': 'packaged build (opt-in: ROZGAR_PACKAGED_EXE)',
  'tracker-worker.spec.ts': 'Electron-as-Node tracker probe; no network code is loaded',
  // M4-3: the installed (fused) app refuses the guard's switches; the spec watches every socket of its
  // process tree with `lsof` and fails on any non-loopback connection (detection, not prevention).
  'm4-2-install.spec.ts': 'packaged build installed from the dmg (opt-in: ROZGAR_INSTALLED_APP); sockets watched with lsof',
  // M4-4: only the "fused build ignores the e2e seams" check spawns the installed app directly (same
  // reason as m4-2-install); the UI flow drives the test-only copy through the guard.
  'm4-4-packaged-flow.spec.ts': 'installed fused build (opt-in: ROZGAR_INSTALLED_APP); sockets watched with lsof',
  // M4 Tester B: B4-B01 (shipped binary renamed "Electron") and B4-B07 (entitlements) probes on a temp
  // copy of the installed fused build; fresh profile, nothing configured; sockets watched with lsof.
  'm4-testerB-ispackaged-spoof.spec.ts': 'packaged build installed from the dmg (opt-in: ROZGAR_INSTALLED_APP); sockets watched with lsof',
};

/** Starts a child process (any child_process launcher). */
const SPAWNS = /\b(spawn|spawnSync|execFile|execFileSync|fork|exec|execSync)\(/;
/**
 * Refers to an app binary that the guard cannot wrap (M4-3, stricter than B2-08): a packaged build
 * (`ROZGAR_PACKAGED_EXE`), the app installed from the dmg (`ROZGAR_INSTALLED_APP`, `Contents/MacOS`),
 * or Electron run as Node (`require('electron')` as a path, `node_modules/electron/path.txt`, the
 * `dist` binary, `ELECTRON_RUN_AS_NODE`).
 */
const APP_BINARY =
  /ROZGAR_PACKAGED_EXE|ROZGAR_INSTALLED_APP|createRequire\(import\.meta\.url\)\(['"]electron['"]\)|path\.txt|ELECTRON_RUN_AS_NODE|Contents.{1,8}MacOS|electron.{1,8}dist/;

describe('B2-08: every e2e spec goes through the net guard', () => {
  it('finds the specs', () => {
    expect(specs.length).toBeGreaterThan(10);
  });

  it.each(specs)('%s imports test/expect from ./net-guard and never Playwright directly', (f) => {
    const s = src(f);
    expect(s).toMatch(/import \{[^}]*\btest\b[^}]*\} from '\.\/net-guard';/);
    // Only type imports may come from Playwright itself.
    const direct = [...s.matchAll(/^import (?!type )[^;]*from '@playwright\/test';/gm)];
    expect(direct.map((m) => m[0])).toEqual([]);
    expect(code(f)).not.toMatch(/\b_electron\b/);
    expect(s).not.toMatch(/require\(['"]@playwright\/test['"]\)/);
  });

  it.each(specs)('%s: any app launch outside Playwright is an allow-listed, opt-in case', (f) => {
    const s = src(f);
    const spawnsApp = SPAWNS.test(s) && APP_BINARY.test(s);
    if (!spawnsApp) return;
    expect(UNGUARDED_LAUNCHERS[f], `${f} starts the app outside the guard`).toBeDefined();
    if (UNGUARDED_LAUNCHERS[f]!.startsWith('packaged')) expect(s).toMatch(/test\.skip\(!exe/);
  });

  it('every allow-listed launcher still exists and still launches outside the guard (no stale entries)', () => {
    for (const f of Object.keys(UNGUARDED_LAUNCHERS)) {
      expect(specs, f).toContain(f);
      expect(SPAWNS.test(src(f)) && APP_BINARY.test(src(f)), f).toBe(true);
    }
  });

  it('the detector catches each way of starting the app outside Playwright (M4-3)', () => {
    const hits = [
      "spawn(join(process.env['ROZGAR_INSTALLED_APP'], 'Contents', 'MacOS', 'Rozgar'), [])",
      "spawn(process.env['ROZGAR_PACKAGED_EXE'], [])",
      "execFileSync(join(root, 'node_modules', 'electron', 'dist', readFileSync(join(root, 'node_modules', 'electron', 'path.txt'), 'utf8')), [])",
      "spawnSync(bin, ['-e', 'x'], { env: { ELECTRON_RUN_AS_NODE: '1' } })",
      "fork(file, [], { execPath: createRequire(import.meta.url)('electron') })",
      "exec(`${appDir}/Contents/MacOS/Rozgar --user-data-dir=x`)",
    ];
    for (const h of hits) expect(SPAWNS.test(h) && APP_BINARY.test(h), h).toBe(true);
    expect(SPAWNS.test("execFileSync('/usr/bin/codesign', ['--verify'])") && APP_BINARY.test("execFileSync('/usr/bin/codesign', ['--verify'])")).toBe(false);
  });

  it('helpers (non-spec .ts files) never start the app outside the guard', () => {
    const helpers = readdirSync(e2e).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts') && f !== 'net-guard.ts');
    expect(helpers.filter((f) => SPAWNS.test(src(f)) && APP_BINARY.test(src(f)))).toEqual([]);
  });

  it('the helper is the only importer of Playwright test/_electron in tests/e2e', () => {
    const helpers = readdirSync(e2e).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'));
    const users = helpers.filter((f) => /import \{[^}]*\b(_electron|test)\b[^}]*\} from '@playwright\/test'/.test(src(f)));
    expect(users).toEqual(['net-guard.ts']);
  });
});

describe('B2-08: the Node-side preload', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rozgar-netguard-unit-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function run(script: string): { out: string; log: { kind: string; target: string }[] } {
    const log = join(dir, `log-${Math.random().toString(36).slice(2)}.jsonl`);
    writeFileSync(log, '');
    const file = join(dir, `s-${Math.random().toString(36).slice(2)}.cjs`);
    writeFileSync(file, script);
    const out = execFileSync(process.execPath, ['--require', PRELOAD, file], {
      env: { PATH: process.env['PATH'] ?? '', ROZGAR_E2E_NET_LOG: log, ROZGAR_E2E_NET_PROXY: 'http://127.0.0.1:9' },
      encoding: 'utf8',
      timeout: 20_000,
    });
    const lines = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { kind: string; target: string });
    return { out, log: lines };
  }

  it('refuses and records http, https, tls, net, fetch and DNS for non-loopback hosts', () => {
    const r = run(`
      const out = {};
      const done = (k) => (e) => { out[k] = e && e.code ? e.code : String(e); };
      const p = [];
      p.push(new Promise((res) => { const q = require('https').get({ host: '192.0.2.1', path: '/x', timeout: 3000 }, () => { out.https = 'CONNECTED'; res(); }); q.on('error', (e) => { done('https')(e); res(); }); q.on('timeout', () => { out.https = 'TIMEOUT'; q.destroy(); }); }));
      p.push(new Promise((res) => { const q = require('http').get({ hostname: '192.0.2.2', path: '/', timeout: 3000 }, () => { out.http = 'CONNECTED'; res(); }); q.on('error', (e) => { done('http')(e); res(); }); q.on('timeout', () => { out.http = 'TIMEOUT'; q.destroy(); }); }));
      p.push(new Promise((res) => { const s = require('tls').connect({ host: '192.0.2.3', port: 443 }); s.on('error', (e) => { done('tls')(e); res(); }); }));
      p.push(new Promise((res) => { const s = require('net').connect(80, '192.0.2.4'); s.on('error', (e) => { done('net')(e); res(); }); }));
      p.push(fetch('https://192.0.2.5/', { signal: AbortSignal.timeout(3000) }).then(() => { out.fetch = 'CONNECTED'; }, (e) => { out.fetch = String(e.cause && e.cause.code || e.name); }));
      p.push(require('dns').promises.lookup('rozgar-unit.invalid').then(() => { out.dnsp = 'RESOLVED'; }, done('dnsp')));
      p.push(new Promise((res) => require('dns').lookup('rozgar-unit2.invalid', (e) => { done('dns')(e); res(); })));
      Promise.all(p).then(() => console.log(JSON.stringify(out)));
    `);
    const out = JSON.parse(r.out) as Record<string, string>;
    expect(out).toMatchObject({ https: 'ECONNREFUSED', http: 'ECONNREFUSED', tls: 'ECONNREFUSED', net: 'ECONNREFUSED', fetch: 'ECONNREFUSED', dnsp: 'ENOTFOUND', dns: 'ENOTFOUND' });
    const seen = r.log.map((l) => `${l.kind} ${l.target}`);
    for (const t of ['tcp 192.0.2.1:443', 'tcp 192.0.2.2:80', 'tcp 192.0.2.3:443', 'tcp 192.0.2.4:80', 'tcp 192.0.2.5:443', 'dns.promises.lookup rozgar-unit.invalid', 'dns.lookup rozgar-unit2.invalid']) {
      expect(seen).toContain(t);
    }
  });

  it('keeps loopback and Unix sockets working and records nothing for them', () => {
    const sock = join(dir, 's.sock');
    const r = run(`
      const http = require('http'); const net = require('net');
      const srv = http.createServer((q, s) => s.end('ok')).listen(0, '127.0.0.1', async () => {
        const port = srv.address().port;
        const a = await (await fetch('http://127.0.0.1:' + port + '/')).text();
        const b = await (await fetch('http://localhost:' + port + '/')).text();
        const u = net.createServer((c) => c.end('unix')).listen(${JSON.stringify(sock)}, () => {
          const c = net.connect(${JSON.stringify(sock)}); let d = '';
          c.on('data', (x) => (d += x)); c.on('end', () => { console.log(JSON.stringify([a, b, d])); srv.close(); u.close(); });
        });
      });
    `);
    expect(JSON.parse(r.out)).toEqual(['ok', 'ok', 'unix']);
    expect(r.log).toEqual([]);
  });

  it('adds the proxy and resolve-nothing switches to a Chrome the process spawns', () => {
    const chrome = join(dir, 'Google Chrome');
    writeFileSync(chrome, '#!/bin/sh\nfor a in "$@"; do echo "$a"; done\n');
    chmodSync(chrome, 0o755);
    const r = run(`
      const out = require('child_process').spawn(${JSON.stringify(chrome)}, ['--headless']);
      let d = ''; out.stdout.on('data', (x) => (d += x)); out.on('close', () => console.log(JSON.stringify(d.trim().split('\\n'))));
    `);
    const args = JSON.parse(r.out) as string[];
    expect(args).toEqual(['--headless', '--proxy-server=http://127.0.0.1:9', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1']);
  });
});
