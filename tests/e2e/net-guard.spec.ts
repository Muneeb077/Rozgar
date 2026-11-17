/**
 * Self-test of the B2-08 e2e no-network guard (`./net-guard.ts`) in the real unpackaged app.
 *
 * Only TEST-NET addresses (192.0.2.0/24, RFC 5737: never routed) and the reserved `.invalid` TLD
 * (RFC 6761) are used for the provoked attempts, so even a broken guard reaches no real host. The real
 * discovery run (the B2-08 incident) is only started after those checks passed.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { electron, expect, test, type ElectronApplication, type Page } from './net-guard';
import { MOCK_KEYCHAIN } from './launch-args';

test.describe.configure({ mode: 'serial' });

const appRoot = join(import.meta.dirname, '..', '..');
let userDataDir: string;
let app: ElectronApplication;
let page: Page;

test.beforeAll(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'rozgar-e2e-netguard-app-'));
  const env = { ...process.env } as Record<string, string>;
  delete env['ELECTRON_RENDERER_URL'];
  app = await electron.launch({ args: [appRoot, `--user-data-dir=${userDataDir}`, MOCK_KEYCHAIN], cwd: appRoot, env });
  page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
});

test.afterAll(async () => {
  await app?.close().catch(() => undefined);
  rmSync(userDataDir, { recursive: true, force: true });
});

test('B2-08 guard: the app still starts and loopback stays reachable from main', async ({ netGuard }) => {
  expect(await page.evaluate(() => window.rozgar.app.ping())).toBe('pong');
  const server = createServer((_req, res) => res.end('loopback-ok'));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const port = (server.address() as AddressInfo).port;
    const body = await app.evaluate(async (_e, p) => (await fetch(`http://127.0.0.1:${p}/`)).text(), port);
    expect(body).toBe('loopback-ok');
  } finally {
    server.close();
  }
  expect(netGuard.take()).toEqual([]);
});

test('B2-08 guard: Node sockets, DNS, fetch, Chromium net and shell.openExternal are refused and recorded', async ({ netGuard }) => {
  const results = await app.evaluate(async ({ net, shell }) => {
    const https = process.getBuiltinModule('node:https');
    const dns = process.getBuiltinModule('node:dns/promises');
    const out: Record<string, string> = {};
    const err = (e: unknown) => (e instanceof Error ? `${(e as NodeJS.ErrnoException).code ?? ''} ${e.message}` : String(e));
    out['https'] = await new Promise<string>((resolve) => {
      const r = https.get({ host: '192.0.2.1', port: 443, path: '/', timeout: 3_000 }, () => resolve('CONNECTED'));
      r.on('error', (e) => resolve(err(e)));
      r.on('timeout', () => {
        r.destroy();
        resolve('TIMEOUT');
      });
    });
    out['dns'] = await dns.lookup('rozgar-net-guard-check.invalid').then(() => 'RESOLVED', err);
    out['fetch'] = await fetch('https://192.0.2.2/', { signal: AbortSignal.timeout(3_000) }).then(() => 'CONNECTED', err);
    out['net.fetch'] = await net.fetch('https://192.0.2.3/').then((r) => `STATUS ${r.status}`, err);
    out['openExternal'] = await shell.openExternal('https://rozgar-net-guard-check.invalid/').then(() => 'OPENED', err);
    return out;
  });
  expect(results['https']).toContain('ECONNREFUSED');
  expect(results['dns']).toContain('ENOTFOUND');
  expect(results['fetch']).not.toBe('CONNECTED');
  expect(results['net.fetch']).not.toMatch(/^STATUS 2/);
  expect(results['openExternal']).toContain('refused');
  const seen = netGuard.take();
  const kinds = seen.map((a) => `${a.kind} ${a.target}`);
  expect(kinds).toEqual(
    expect.arrayContaining([
      'tcp 192.0.2.1:443',
      'dns.promises.lookup rozgar-net-guard-check.invalid',
      'tcp 192.0.2.2:443',
      'proxy-connect 192.0.2.3:443',
      'openExternal https://rozgar-net-guard-check.invalid/',
    ]),
  );
});

test('B2-08 guard: a real discovery run (the original incident) cannot leave the machine', async ({ netGuard }) => {
  test.setTimeout(90_000);
  const started = await page.evaluate(() => window.rozgar.discovery.runNow());
  expect(started.started).toBe(true);
  await expect
    .poll(async () => (await page.evaluate(() => window.rozgar.discovery.status())).state, { timeout: 60_000, intervals: [500] })
    .not.toBe('running');
  const seen = netGuard.take();
  // The job boards were tried, and every try stopped at the guard (DNS refused before any query).
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.every((a) => a.kind.startsWith('dns') || a.kind === 'tcp' || a.kind.startsWith('proxy'))).toBe(true);
  expect(seen.some((a) => /greenhouse|lever|ashby|jobbank|canada\.ca/.test(a.target))).toBe(true);
});

test.fail('B2-08 guard: an attempt nobody consumed fails the test (expected failure)', async () => {
  await app.evaluate(async () => {
    await fetch('https://198.51.100.4/', { signal: AbortSignal.timeout(2_000) }).catch(() => undefined);
  });
});
