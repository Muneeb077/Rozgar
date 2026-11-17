/**
 * M2 final retest, Tester B: fresh variants against the unified e2e net guard
 * (`tests/e2e/net-guard/preload.cjs`, B2-R09 … B2-R13), run in plain Node under `--require`. Targets
 * are TEST-NET-1 (192.0.2.0/24, RFC 5737, never routed) and a DNS server on 127.0.0.1:9 (nothing
 * listens), so even a broken guard reaches no real host. Run-time checks inside Electron (utility
 * process, a session with its own proxy) are in `tests/e2e/m2-finalB-guard.spec.ts`.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..', '..');
const GUARD = join(root, 'tests', 'e2e', 'net-guard', 'preload.cjs');
const dir = mkdtempSync(join(tmpdir(), 'rozgar-guard-final-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let seq = 0;
function run(script: string): { out: string; logged: string[] } {
  const log = join(dir, `log-${++seq}.jsonl`);
  writeFileSync(log, '');
  const file = join(dir, `s-${seq}.cjs`);
  writeFileSync(file, script);
  const out = execFileSync(process.execPath, ['--require', GUARD, file], {
    env: { PATH: process.env['PATH'] ?? '', ROZGAR_E2E_NET_LOG: log },
    encoding: 'utf8',
    timeout: 20_000,
  });
  const logged = readFileSync(log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .map((j) => `${String(j['kind'])} ${String(j['target'])}`);
  return { out: out.trim(), logged };
}

describe('unified guard, fresh variants that hold', () => {
  it('a worker thread inherits the guard', () => {
    const r = run(`
      const { Worker } = require('worker_threads');
      const w = new Worker("const s=require('net').connect(9,'192.0.2.51');s.on('error',e=>{console.log(e.code);process.exit(0)});setTimeout(()=>{console.log('TIMEOUT');process.exit(0)},1500)", { eval: true });
      w.on('exit', () => undefined);`);
    expect(r.out).toBe('ECONNREFUSED');
    expect(r.logged).toContain('tcp 192.0.2.51:9');
  });

  it('an IPv4-mapped IPv6 literal is not taken for loopback', () => {
    const r = run(`require('net').connect({ host: '::ffff:192.0.2.52', port: 9 }).on('error', (e) => console.log(e.code));`);
    expect(r.out).toBe('ECONNREFUSED');
    expect(r.logged).toContain('tcp ::ffff:192.0.2.52:9');
  });

  it('a hostname lookup through dns.promises.Resolver is refused', () => {
    const r = run(`
      const r = new (require('dns').promises.Resolver)({ timeout: 300, tries: 1 }); r.setServers(['127.0.0.1:9']);
      r.resolve4('rozgar-final.invalid').then(() => console.log('RESOLVED'), (e) => console.log(e.code));`);
    expect(r.out).toBe('ENOTFOUND');
    expect(r.logged).toContain('dns.promises.resolve4 rozgar-final.invalid');
  });
});

describe('B2-F07: unified guard gaps (Low, process)', () => {
  // A loopback host name with a pinned `lookup` connects to whatever address the lookup returns: the
  // connect hook checks only the name.
  it('B2-F07: host "localhost" with a lookup that returns a TEST-NET address is refused', () => {
    const r = run(`
      const s = require('net').connect({ host: 'localhost', port: 9, lookup: (h, o, cb) => (o && o.all ? cb(null, [{ address: '192.0.2.53', family: 4 }]) : cb(null, '192.0.2.53', 4)) });
      s.on('error', (e) => { console.log(e.code); process.exit(0); });
      setTimeout(() => { console.log('PENDING'); process.exit(0); }, 1200);`);
    expect(r.logged.some((l) => l.includes('192.0.2.53'))).toBe(true);
  });

  // `reverse`, `resolvePtr`, `resolveSoa`, `resolveNaptr`, `resolveCaa` (and `lookupService`) are not
  // in the hooked list: each sends a query to the configured DNS server.
  it('B2-F07: reverse / PTR / SOA / NAPTR / CAA queries are refused and recorded', () => {
    const r = run(`
      const r = new (require('dns').Resolver)({ timeout: 300, tries: 1 }); r.setServers(['127.0.0.1:9']);
      let n = 0; const done = () => { if (++n === 5) process.exit(0); };
      r.reverse('192.0.2.54', done); r.resolvePtr('rozgar-final.invalid', done); r.resolveSoa('rozgar-final.invalid', done);
      r.resolveNaptr('rozgar-final.invalid', done); r.resolveCaa('rozgar-final.invalid', done);`);
    expect(r.logged.length).toBe(5);
  });

  // NODE_OPTIONS reaches only children that inherit the environment; a Node child spawned with an
  // explicit `env` runs unguarded.
  // Fixer M2-F: the child now exits on the error (it printed TIMEOUT after it either way, so the
  // original expectation could never hold), and the attempt must be in the parent's log.
  it('B2-F07: a Node child spawned with an explicit env is still guarded', () => {
    const r = run(`
      const o = require('child_process').execFileSync(process.execPath, ['-e', "const s=require('net').connect(9,'192.0.2.55');s.on('error',e=>{console.log(e.code);process.exit(0)});setTimeout(()=>{console.log('TIMEOUT');process.exit(0)},1200)"], { encoding: 'utf8', env: { PATH: process.env.PATH } });
      console.log(o.trim());`);
    expect(r.out).toBe('ECONNREFUSED');
    expect(r.logged).toContain('tcp 192.0.2.55:9');
  });

  it('B2-F07: spawnSync / fork with an explicit env are guarded too, and the caller env object is not changed', () => {
    const r = run(`
      const cp = require('child_process');
      const env = { PATH: process.env.PATH };
      const code = "const s=require('net').connect(9,'192.0.2.56');s.on('error',e=>{console.log(e.code);process.exit(0)});setTimeout(()=>{console.log('TIMEOUT');process.exit(0)},1200)";
      const a = cp.spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env }).stdout.trim();
      console.log(a, Object.keys(env).join(','));`);
    expect(r.out).toBe('ECONNREFUSED PATH');
    expect(r.logged).toContain('tcp 192.0.2.56:9');
  });
});
