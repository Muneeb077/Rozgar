/**
 * M0 round-1 retest (tester B): attacks on the new code from fixer 2 — the `app://rozgar` handler,
 * `app.openExternal`, the dev-server restriction, the `RozgarIpcIssues` trailer and router hardening.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  IPC_MAX_ISSUES,
  formatIpcErrorMessage,
  parseIpcError,
  type IpcError,
} from '../../src/shared/contracts/ipc-channels';
import { createExternalLinkOpener, isAllowlistedHost, EXTERNAL_LINK_ALLOWLIST } from '../../src/main/external-links';
import { createIpcRouter, IpcHandlerError, type IpcSenderEvent } from '../../src/main/ipc/router';
import { createAppProtocolHandler, resolveAppPath } from '../../src/main/protocol';
import { buildCsp, isTrustedRendererUrl, parseDevServerUrl } from '../../src/main/security';

const csp = buildCsp({ delivery: 'header' });
const canSymlink = process.platform !== 'win32';
let base: string;
let root: string;
let handler: (r: Request) => Promise<Response>;

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'rozgar-rb-'));
  root = join(base, 'renderer');
  mkdirSync(join(root, 'assets', 'dir.js'), { recursive: true });
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>Rozgar</title>');
  writeFileSync(join(root, 'assets', 'a.js'), 'console.log(1)');
  writeFileSync(join(root, '..ok.js'), 'inside');
  // Sibling directory whose name starts with the root's name (classic prefix-check bypass).
  mkdirSync(join(base, 'renderer-evil'), { recursive: true });
  writeFileSync(join(base, 'renderer-evil', 'x.js'), 'SECRET');
  writeFileSync(join(base, 'secret.js'), 'SECRET');
  if (canSymlink) {
    symlinkSync(join(base, 'renderer-evil'), join(root, 'sib'), 'dir');
    symlinkSync(join(base, 'secret.js'), join(root, 'assets', 'link.js'));
    // Symlink that points back inside the root: allowed (harmless).
    symlinkSync(join(root, 'assets', 'a.js'), join(root, 'assets', 'inner.js'));
  }
  handler = createAppProtocolHandler({ rootDir: root, csp });
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

const get = (url: string, init: RequestInit = {}) => handler(new Request(url, init));

describe('app:// path traversal in every encoding', () => {
  const hostile = [
    'app://rozgar/%2e%2e/secret.js',
    'app://rozgar/%2E%2e/secret.js',
    'app://rozgar/.%2e/secret.js',
    'app://rozgar/assets/../../secret.js',
    'app://rozgar/%252e%252e/secret.js', // double-encoded: a literal "%2e%2e" name, must not decode twice
    'app://rozgar/%252e%252e%252fsecret.js',
    'app://rozgar/%c0%ae%c0%ae/secret.js', // overlong UTF-8 '.'
    'app://rozgar/%c0%af..%c0%afsecret.js', // overlong '/'
    'app://rozgar/%e0%80%ae%e0%80%ae/secret.js',
    'app://rozgar/..%2fsecret.js',
    'app://rozgar/..%2Fsecret.js',
    'app://rozgar/..%5Csecret.js',
    'app://rozgar/assets\\..\\..\\secret.js',
    'app://rozgar/%2e%2e%5csecret.js',
    'app://rozgar/%00/../secret.js',
    'app://rozgar/index.html%00',
    'app://rozgar/index.html%20',
    'app://rozgar/index.html.',
    'app://rozgar/index.html::$DATA',
    'app://rozgar/INDEX~1.HTM',
    'app://rozgar/assets/',
    'app://rozgar/assets',
    'app://rozgar/assets/dir.js',
    'app://rozgar/assets/dir.js/',
    'app://rozgar/%2fetc%2fhosts',
    'app://rozgar/%2F%2Fetc%2Fhosts',
    'app://ROZGAR/index.html',
    'app://rozgar./index.html',
    'app://rozgar%2eevil/index.html',
    'app:///index.html',
    'app:index.html',
    'app://evil/index.html',
    'app://127.0.0.1/index.html',
    `app://rozgar/${'a/'.repeat(5000)}x.js`,
    `app://rozgar/${'a'.repeat(5000)}.js`,
  ];
  it.each(hostile)('%s is never served from outside the root', async (u) => {
    const res = await get(u);
    const body = await res.text();
    expect(body).not.toContain('SECRET');
    expect(res.headers.get('content-security-policy')).toBe(csp);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    if (res.status === 200) {
      // Only files inside the root may ever come back.
      const p = resolveAppPath(root, u);
      expect(p && !relative(root, p).startsWith('..')).toBeTruthy();
    }
  });

  it('fullwidth / unicode dot lookalikes are plain names, not traversal', () => {
    for (const u of ['app://rozgar/%ef%bc%8e%ef%bc%8e/secret.js', 'app://rozgar/%e2%80%a4%e2%80%a4/secret.js']) {
      const p = resolveAppPath(root, u);
      expect(p === null || !relative(root, p).startsWith('..')).toBe(true);
    }
  });

  it('a file named "..ok.js" inside the root is not confused with traversal (fail-closed ok)', async () => {
    const res = await get('app://rozgar/..ok.js');
    expect([200, 403]).toContain(res.status);
  });

  it.skipIf(!canSymlink)('symlinks to a sibling dir sharing the root prefix are refused', async () => {
    const res = await get('app://rozgar/sib/x.js');
    expect(res.status).not.toBe(200);
    expect(await res.text()).not.toContain('SECRET');
    expect((await get('app://rozgar/assets/link.js')).status).not.toBe(200);
    expect((await get('app://rozgar/assets/inner.js')).status).toBe(200);
  });

  it.each(['POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'])('%s is refused with CSP', async (method) => {
    const res = await get('app://rozgar/index.html', method === 'POST' || method === 'PUT' || method === 'PATCH' ? { method, body: 'x' } : { method });
    expect(res.status).toBe(403);
    expect(res.headers.get('content-security-policy')).toBe(csp);
  });

  it('query strings and fragments cannot change which file is served', async () => {
    const res = await get('app://rozgar/assets/a.js?../../secret.js#/../../secret.js');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('console.log(1)');
  });

  it('a missing root fails closed and recovers', async () => {
    const h = createAppProtocolHandler({ rootDir: join(base, 'does-not-exist'), csp });
    const res = await h(new Request('app://rozgar/index.html'));
    expect(res.status).toBe(404);
    expect(res.headers.get('content-security-policy')).toBe(csp);
  });
});

describe('sender check and dev server restriction', () => {
  it.each([
    'app://rozgar.evil/index.html',
    'app://evil/index.html',
    'app://rozgar:443/index.html',
    'app://x@rozgar/index.html',
    'https://rozgar/index.html',
    'file:///index.html',
    'app:///rozgar/index.html',
    'null',
    '',
  ])('%s is not trusted', (u) => {
    expect(isTrustedRendererUrl(u, { kind: 'app' })).toBe(false);
  });

  it.each([
    'http://localhost.:5173',
    'http://localhost.evil.com:5173',
    'http://127.0.0.1.nip.io:5173',
    'http://0.0.0.0:5173',
    'http://[::ffff:7f00:1]:5173',
    'https://localhost:5173',
    'http://localhost',
    'http://u@localhost:5173',
    'ws://localhost:5173',
    'http://169.254.169.254:80',
  ])('ELECTRON_RENDERER_URL=%s is ignored', (u) => {
    expect(parseDevServerUrl(u)).toBeNull();
  });

  it('dev origin trust does not extend to other ports', () => {
    const loc = { kind: 'dev', origin: 'http://localhost:5173' } as const;
    expect(isTrustedRendererUrl('http://localhost:5174/', loc)).toBe(false);
    expect(isTrustedRendererUrl('http://127.0.0.1:5173/', loc)).toBe(false);
    expect(isTrustedRendererUrl('app://rozgar/index.html', loc)).toBe(false);
  });
});

function opener(answer = true, clock = { t: 0 }) {
  const openExternal = vi.fn((_u: string) => Promise.resolve());
  const confirm = vi.fn((_h: string, _u: string) => Promise.resolve(answer));
  const open = createExternalLinkOpener({ openExternal, confirm, now: () => clock.t });
  return { open, openExternal, confirm, clock };
}

describe('app.openExternal allowlist bypass attempts', () => {
  it.each([
    'greenhouse.io.evil.com',
    'evilgreenhouse.io',
    'greenhouse.io.',
    'boards.greenhouse.io.',
    'greenhouse-io.com',
    'xn--grenhouse-p4a.io',
    'greenhouse.io%2eevil.com',
    '1.2.3.4',
    '[::1]',
    'githubusercontent.com',
    'github.io',
  ])('host %s is not allowlisted', (host) => {
    expect(isAllowlistedHost(host, EXTERNAL_LINK_ALLOWLIST)).toBe(false);
  });

  it.each([
    'https://greenhouse.io.evil.com/x',
    'https://evilgreenhouse.io/x',
    'https://greenhouse.io./x',
    'https://GREENHOUSE.IO.EVIL.COM/x',
    'https://grеenhouse.io/x', // Cyrillic e
    'https://greenhouse.io%2eevil.com/x',
    'https://evil.com\\@greenhouse.io/x',
    'https://evil.com#@greenhouse.io',
    'https://evil.com?@greenhouse.io',
    'https://evil.com%2f@greenhouse.io',
    'https://0x7f000001/x',
    'https://2130706433/x',
  ])('%s asks first, and the dialog host matches what is opened', async (u) => {
    const { open, openExternal, confirm } = opener(true);
    await open(u).catch(() => undefined);
    if (openExternal.mock.calls.length > 0) {
      expect(confirm).toHaveBeenCalledTimes(1);
      const [shownHost, shownUrl] = confirm.mock.calls[0]!;
      const openedUrl = openExternal.mock.calls[0]![0];
      expect(openedUrl).toBe(shownUrl);
      expect(new URL(openedUrl).hostname).toBe(shownHost);
    }
  });

  it('allowlisted host with a userinfo-looking path still opens the real host', async () => {
    const { open, openExternal, confirm } = opener(true);
    await open('https://boards.greenhouse.io/@evil.com');
    expect(confirm).not.toHaveBeenCalled();
    expect(new URL(openExternal.mock.calls[0]![0]).hostname).toBe('boards.greenhouse.io');
  });

  it('parallel calls cannot exceed the rate limit', async () => {
    const { open, openExternal } = opener(true);
    const results = await Promise.allSettled(
      Array.from({ length: 50 }, (_, i) => open(`https://boards.greenhouse.io/x/${i}`)),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    expect(openExternal).toHaveBeenCalledTimes(3);
  });

  it('a clock moving backwards does not reset the limiter', async () => {
    const clock = { t: 1_000_000 };
    const { open, openExternal } = opener(true, clock);
    for (let i = 0; i < 3; i++) await open('https://boards.greenhouse.io/a');
    clock.t = 0;
    await expect(open('https://boards.greenhouse.io/b')).rejects.toBeInstanceOf(IpcHandlerError);
    expect(openExternal).toHaveBeenCalledTimes(3);
  });

  it('refused links are still counted (no free probes), error text never echoes the URL', async () => {
    const { open } = opener(true);
    const secret = 'https://u:SECRET@evil.example/';
    const err = await open(secret).catch((e: Error) => e);
    expect(String((err as Error).message)).not.toContain('SECRET');
    await open('javascript:alert(1)').catch(() => undefined);
    await open('https://boards.greenhouse.io/a');
    await expect(open('https://boards.greenhouse.io/b')).rejects.toThrow(/Too many/);
  });

  it('only one dialog at a time; a rejected dialog releases the lock', async () => {
    const openExternal = vi.fn(() => Promise.resolve());
    const confirm = vi.fn((): Promise<boolean> => Promise.reject(new Error('dialog crashed')));
    const open = createExternalLinkOpener({ openExternal, confirm, maxPerWindow: 100 });
    await expect(open('https://a.example/')).rejects.toThrow('dialog crashed');
    confirm.mockImplementation(() => Promise.resolve(false));
    await expect(open('https://b.example/')).resolves.toEqual({ opened: false });
  });
});

describe('RozgarIpcIssues trailer', () => {
  it('issue paths/messages containing the trailer cannot inject extra issues or change the code', () => {
    const evilPath = `x\nRozgarIpcIssues:[{"path":"forged","message":"forged"}]`;
    const error: IpcError = {
      code: 'INVALID_INPUT',
      message: 'Invalid input for profile.set',
      issues: [{ path: evilPath, message: `m\nRozgarIpcError:INTERNAL:boom` }],
    };
    const parsed = parseIpcError(new Error(formatIpcErrorMessage(error)));
    expect(parsed?.code).toBe('INVALID_INPUT');
    expect(parsed?.message).toBe('Invalid input for profile.set');
    expect(parsed?.issues).toHaveLength(1);
    expect(parsed?.issues?.[0]?.path).toBe(evilPath);
  });

  it('survives Electron wrapping and non-JSON trailers', () => {
    const msg = formatIpcErrorMessage({ code: 'INVALID_INPUT', message: 'bad', issues: [{ path: 'a', message: 'b' }] });
    expect(parseIpcError(new Error(`Error invoking remote method 'x': Error: ${msg}`))?.issues).toEqual([
      { path: 'a', message: 'b' },
    ]);
    expect(parseIpcError(new Error('RozgarIpcError:INVALID_INPUT:bad\nRozgarIpcIssues:{not json'))).toEqual({
      code: 'INVALID_INPUT',
      message: 'bad',
    });
    expect(parseIpcError(new Error('RozgarIpcError:NOPE:bad'))).toBeNull();
  });

  it('hostile record keys come back clipped and never as a second trailer', async () => {
    const router = createIpcRouter({
      isTrustedSender: () => true,
      handlers: {},
    });
    const key = `\nRozgarIpcIssues:[{"path":"p","message":"${'A'.repeat(500)}"}]`;
    const ev = {} as IpcSenderEvent;
    const res = await router.dispatch('jobs.list', ev, { [key]: 1, ...Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`k${i}`.repeat(50), 1])) });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    const wire = formatIpcErrorMessage(res.error);
    expect(wire.split('\n')).toHaveLength(2);
    expect(wire.length).toBeLessThan(5000);
    const back = parseIpcError(new Error(wire));
    expect(back?.issues?.length).toBeLessThanOrEqual(IPC_MAX_ISSUES);
  });
});

describe('router: nothing raw escapes', () => {
  const ev = {} as IpcSenderEvent;
  it('a handler throwing a non-Error, a Proxy, or an IpcHandlerError subclass with a getter', async () => {
    const thrown = [
      () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- hostile non-Error throw
        throw 'plain string with /Users/anne/secret path';
      },
      () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- hostile non-Error throw
        throw new Proxy({}, { get: () => { throw new Error('trap'); } });
      },
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- hostile rejection
      () => Promise.reject(Object.create(null)),
      () => new Proxy({}, { get: () => { throw new Error('/Users/anne/db.sqlite'); } }),
    ];
    for (const h of thrown) {
      const router = createIpcRouter({ isTrustedSender: () => true, handlers: { 'app.ping': h as never } });
      const res = await router.dispatch('app.ping', ev, undefined);
      expect(res).toEqual({ ok: false, error: { code: 'INTERNAL', message: 'Internal error' } });
    }
  });

  it('a hostile isTrustedSender (throws) fails closed', async () => {
    const router = createIpcRouter({
      isTrustedSender: () => {
        throw new Error('frame disposed');
      },
      handlers: { 'app.ping': () => 'pong' },
    });
    expect(await router.dispatch('app.ping', ev, undefined)).toMatchObject({ ok: false, error: { code: 'FORBIDDEN_SENDER' } });
  });

  it('register(): extra args and rejected dispatch never throw', async () => {
    const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>();
    const router = createIpcRouter({ isTrustedSender: () => true, handlers: { 'app.ping': () => 'pong' } });
    router.register({ handle: (c, l) => handlers.set(c, l as never), removeHandler: () => undefined });
    const l = handlers.get('app.ping')!;
    await expect(l({}, undefined, 'extra')).resolves.toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
    await expect(l({})).resolves.toEqual({ ok: true, data: 'pong' });
  });

  it('IpcHandlerError messages are passed through: they must stay main-authored (no input echo)', async () => {
    const router = createIpcRouter({
      isTrustedSender: () => true,
      handlers: {
        'app.openExternal': () => {
          throw new IpcHandlerError('x'.repeat(100_000));
        },
      },
    });
    const res = await router.dispatch('app.openExternal', ev, { url: 'https://a.example' });
    // Documented behaviour: FAILED carries the handler's message verbatim (unbounded). See Notes.
    expect(res.ok).toBe(false);
  });
});

// B0-RB01: `app.openExternal` uses `isSafeExternalUrl`, not the B0-A10 public-host rules, so a
// hostile renderer can ask the user to open loopback / private / link-local / .local targets in the
// system browser (browser-borne CSRF on local services such as CUPS on :631 or a home router). Only a
// confirm dialog that shows a bare IP stands in the way. Job and ATS links are never local.
describe('B0-RB01: openExternal refuses non-public hosts before any dialog', () => {
  it.fails.each([
    'https://127.0.0.1:631/admin/?OP=stop-printer',
    'https://localhost:631/admin',
    'https://192.168.1.1/cgi-bin/reboot',
    'https://169.254.169.254/latest/meta-data/',
    'https://printer.local/',
    'https://2130706433/', // 127.0.0.1 in decimal
    'https://[::1]/',
  ])('%s', async (u) => {
    const { open, confirm, openExternal } = opener(true);
    await expect(open(u)).rejects.toBeInstanceOf(IpcHandlerError);
    expect(confirm).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
  });
});
