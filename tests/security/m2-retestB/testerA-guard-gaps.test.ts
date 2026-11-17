/**
 * M2 retest, Tester B: adversarial review of Tester A's B2-08 guard (B2-R09..R13). Since M2 round 2
 * (Fixer M2-D) there is one e2e guard, `tests/e2e/net-guard/preload.cjs` (loaded by
 * `tests/e2e/net-guard.ts` for every launch; Tester A's `tests/helpers/net-guard-preload.cjs` was
 * folded into it and deleted). These cases, once `it.fails` against Tester A's guard, now run against
 * the unified guard and must pass. The attempts target only TEST-NET-1 (192.0.2.0/24, RFC 5737,
 * never routed) or a DNS server on 127.0.0.1:9 (nothing listens), so even a broken guard reaches no
 * real host.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..', '..');
const GUARD = join(root, 'tests', 'e2e', 'net-guard', 'preload.cjs');
const dir = mkdtempSync(join(tmpdir(), 'rozgar-guard-gaps-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let seq = 0;
/** Runs `script` under the guard; returns what the guard logged and the script's stdout. */
function run(script: string, ext = 'cjs'): { out: string; logged: string[]; raw: Record<string, unknown>[] } {
  const log = join(dir, `log-${++seq}.jsonl`);
  writeFileSync(log, '');
  const file = join(dir, `s-${seq}.${ext}`);
  writeFileSync(file, script);
  const out = execFileSync(process.execPath, ['--require', GUARD, file], {
    env: { PATH: process.env['PATH'] ?? '', ROZGAR_E2E_NET_LOG: log },
    encoding: 'utf8',
    timeout: 20_000,
  });
  const raw = readFileSync(log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  return { out: out.trim(), logged: raw.map((j) => `${String(j['kind'])} ${String(j['target'])}`), raw };
}

const HTTPS_IP = `
  const q = require('https').get({ host: '192.0.2.10', path: '/jobs', timeout: 1500 }, () => console.log('CONNECTED'));
  q.on('error', (e) => console.log(e.code)); q.on('timeout', () => { console.log('TIMEOUT'); q.destroy(); });`;
const RESOLVER_CB = `
  const dns = require('dns'); const r = new dns.Resolver({ timeout: 300, tries: 1 }); r.setServers(['127.0.0.1:9']);
  r.resolve4('rozgar-gap.invalid', (e) => console.log(e ? e.code : 'RESOLVED'));`;
const RESOLVE_CB = `
  const dns = require('dns'); dns.setServers(['127.0.0.1:9']);
  dns.resolve4('rozgar-gap2.invalid', (e) => console.log(e ? e.code : 'RESOLVED'));`;
const UDP = `
  const s = require('dgram').createSocket('udp4'); s.send(Buffer.from('x'), 53, '192.0.2.11', (e) => { console.log(e ? e.code : 'SENT'); s.close(); });`;
const UDP_OFFSET = `
  const s = require('dgram').createSocket('udp4'); s.send(Buffer.from('xyz'), 0, 3, 53, '192.0.2.14', (e) => { console.log(e ? e.code : 'SENT'); s.close(); });`;
const UDP_CONNECT = `
  const s = require('dgram').createSocket('udp4'); s.on('error', (e) => { console.log(e.code); s.close(); }); s.connect(53, '192.0.2.13');`;
const UDP_BIND = `
  const s = require('dgram').createSocket('udp4'); s.on('error', (e) => { console.log(e.code); s.close(); }); s.bind(0, '0.0.0.0');`;
const UDP_LOOPBACK = `
  const dgram = require('dgram'); const srv = dgram.createSocket('udp4'); let c;
  srv.on('message', (m) => { console.log(String(m)); srv.close(); c.close(); });
  srv.bind(0, '127.0.0.1', () => { c = dgram.createSocket('udp4'); c.send(Buffer.from('loop'), srv.address().port, '127.0.0.1'); });`;
const CHILD = `
  const out = require('child_process').execFileSync(process.execPath, ['-e', "const s=require('net').connect(9,'192.0.2.12');s.on('error',e=>console.log(e.code));setTimeout(()=>{console.log('TIMEOUT');process.exit(0)},1500)"], { encoding: 'utf8' });
  console.log(out.trim());`;
const ESM = `
  import * as d from 'node:dns/promises';
  import { createRequire } from 'node:module';
  const cjs = createRequire(import.meta.url)('node:dns').promises;
  console.log(d.lookup === cjs.lookup ? 'SAME' : 'STALE');`;

describe('the unified guard: what held before', () => {
  it('refuses net.connect to a TEST-NET address and DNS lookups of non-loopback names; records a stack', () => {
    const r = run(`
      const p = [];
      p.push(new Promise((res) => require('net').connect(9, '192.0.2.1').on('error', (e) => { console.log(e.code); res(); })));
      p.push(new Promise((res) => require('dns').lookup('rozgar-gap0.invalid', (e) => { console.log(e.code); res(); })));
      Promise.all(p);`);
    expect(r.out.split('\n').sort()).toEqual(['ECONNREFUSED', 'ENOTFOUND']);
    expect(r.logged.sort()).toEqual(['dns.lookup rozgar-gap0.invalid', 'tcp 192.0.2.1:9']);
    for (const l of r.raw) expect(typeof l['stack']).toBe('string');
  });

  it('announces itself as globalThis.__rozgarNetGuard (used by the launcher `guardActive`)', () => {
    expect(run(`console.log(typeof globalThis.__rozgarNetGuard)`).out).toBe('object');
  });

  it("Tester A's duplicate preload is gone", () => {
    expect(existsSync(join(root, 'tests', 'helpers', 'net-guard-preload.cjs'))).toBe(false);
  });
});

describe('B2-R09..R12 against the unified guard', () => {
  it('B2-R09: https to an IP literal with a URL path is refused and recorded', () => {
    const r = run(HTTPS_IP);
    expect(r.out).toBe('ECONNREFUSED');
    expect(r.logged).toContain('tcp 192.0.2.10:443');
  });

  it.each([
    ['dns.Resolver', RESOLVER_CB],
    ['dns.resolve4 (callback)', RESOLVE_CB],
  ])('B2-R10: %s for a non-loopback name is refused and recorded', (_l, s) => {
    const r = run(s);
    expect(r.out).toBe('ENOTFOUND');
    expect(r.logged.length).toBeGreaterThan(0);
  });

  it('B2-R11: a UDP datagram to a non-loopback address is refused and recorded', () => {
    expect(run(UDP)).toMatchObject({ out: 'ECONNREFUSED', logged: ['udp 192.0.2.11:53'] });
    expect(run(UDP_OFFSET)).toMatchObject({ out: 'ECONNREFUSED', logged: ['udp 192.0.2.14:53'] });
  });

  it('B2-R11: UDP connect and a wildcard bind are refused and recorded', () => {
    expect(run(UDP_CONNECT)).toMatchObject({ out: 'ECONNREFUSED', logged: ['udp.connect 192.0.2.13:53'] });
    expect(run(UDP_BIND)).toMatchObject({ out: 'ECONNREFUSED', logged: ['udp.bind 0.0.0.0:0'] });
  });

  it('B2-R11: loopback UDP still works and records nothing', () => {
    expect(run(UDP_LOOPBACK)).toMatchObject({ out: 'loop', logged: [] });
  });

  it('B2-R12: a Node child process of the guarded process is guarded too', () => {
    expect(run(CHILD).out).toMatch(/^ECONNREFUSED/);
  });

  // Not a gap: Node builds the ESM facade of a builtin when it is first imported, after the preload
  // patched it (the preload also calls syncBuiltinESMExports).
  it('ESM named imports of node:dns/promises see the patched lookup', () => {
    expect(run(ESM, 'mjs').out).toBe('SAME');
  });
});

describe('B2-R13: Chromium traffic goes through the unified guard', () => {
  // The app's own Chromium stack and the Rozgar browser do not use Node sockets: `net-guard.ts` adds
  // the recording proxy + resolve-nothing switches to every launch. Verified at run time by
  // `tests/e2e/net-guard.spec.ts` (proxy-connect for net.fetch).
  it("Tester A's launchGuarded launches through net-guard.ts, which passes the proxy and host-resolver switches", () => {
    const launcher = readFileSync(join(root, 'tests', 'e2e', 'm2-testerA-launch.ts'), 'utf8');
    expect(launcher).toMatch(/import \{[^}]*\belectron\b[^}]*\} from '\.\/net-guard'/);
    expect(launcher).not.toMatch(/net-guard-preload|ROZGAR_NETGUARD_LOG/);
    const guard = readFileSync(join(root, 'tests', 'e2e', 'net-guard.ts'), 'utf8');
    expect(guard).toMatch(/--proxy-server=/);
    expect(guard).toMatch(/--host-resolver-rules=MAP \* ~NOTFOUND/);
  });

  it('specs that launch Chrome themselves pass the guard switches (apply.spec via the harness, apply-guard.spec)', () => {
    const e2e = (f: string) => readFileSync(join(root, 'tests', 'e2e', f), 'utf8');
    expect(e2e('apply-guard.spec.ts')).toMatch(/guardedBrowserArgs\(\)/);
    expect(e2e('apply.spec.ts')).toMatch(/guardedBrowserArgs\(\)/);
    expect(readFileSync(join(root, 'tests', 'helpers', 'apply-fixtures.ts'), 'utf8')).toMatch(/opts\.browserArgs/);
  });
});
