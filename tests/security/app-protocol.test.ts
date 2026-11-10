/**
 * The app://rozgar/ scheme handler (B0-B03/B0-B04): serves only regular files inside the renderer
 * dir, with CSP and correct MIME types. Fixer 2, M0.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAppProtocolHandler, mimeTypeFor, resolveAppPath } from '../../src/main/protocol';
import { buildCsp } from '../../src/main/security';

const csp = buildCsp({ delivery: 'header' });
// Creating symlinks on Windows needs Developer Mode or admin rights.
const canSymlink = process.platform !== 'win32';
let base: string;
let root: string;
let handler: (r: Request) => Promise<Response>;

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'rozgar-proto-'));
  root = join(base, 'renderer');
  mkdirSync(join(root, 'assets'), { recursive: true });
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>Rozgar</title>');
  writeFileSync(join(root, 'assets', 'index-abc.js'), 'console.log(1)');
  writeFileSync(join(root, 'assets', 'index-abc.css'), 'body{}');
  writeFileSync(join(root, 'assets', 'data.bin'), 'x');
  writeFileSync(join(base, 'secret.txt'), 'SECRET');
  writeFileSync(join(base, 'secret.js'), 'SECRET');
  if (canSymlink) {
    symlinkSync(join(base, 'secret.js'), join(root, 'assets', 'escape.js'));
    symlinkSync(base, join(root, 'up'), 'dir');
  }
  handler = createAppProtocolHandler({ rootDir: root, csp });
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

const get = (url: string, method = 'GET') => handler(new Request(url, { method }));

describe('resolveAppPath', () => {
  it('maps app://rozgar paths into the root', () => {
    expect(resolveAppPath('/r', 'app://rozgar/')).toBe(join('/r', 'index.html'));
    expect(resolveAppPath('/r', 'app://rozgar/index.html?x=1#y')).toBe(join('/r', 'index.html'));
    expect(resolveAppPath('/r', 'app://rozgar/assets/a%20b.js')).toBe(join('/r', 'assets', 'a b.js'));
  });

  it.each([
    'app://evil/index.html',
    'app://rozgar.evil/index.html',
    'app://u:p@rozgar/index.html',
    'app://rozgar:1/index.html',
    'file:///r/index.html',
    'https://rozgar/index.html',
    'app://rozgar/..%2fsecret.txt',
    'app://rozgar/..%5csecret.txt',
    'app://rozgar/assets%5c..%5c..%5csecret.txt',
    'app://rozgar/%2fetc%2fpasswd',
    'app://rozgar//etc/passwd',
    'app://rozgar/C:%5cWindows%5cwin.ini',
    'app://rozgar/c:/Windows/win.ini',
    'app://rozgar/index.html%00.js',
    'app://rozgar/index.html.',
    'app://rozgar/index.html%20',
    'app://rozgar/%E0%A4%A',
    'not a url',
  ])('rejects %j', (url) => {
    expect(resolveAppPath('/r', url)).toBeNull();
  });
});

describe('resolveAppPath: dot segments', () => {
  // The URL parser resolves `.`/`..` (also %2e-encoded) before we see the path, so they clamp at the
  // root instead of escaping it (same as Chromium for a standard scheme).
  it.each([
    ['app://rozgar/%2e%2e/secret.txt', 'secret.txt'],
    ['app://rozgar/assets/%2E%2E/%2E%2E/secret.txt', 'secret.txt'],
    ['app://rozgar/../../../etc/passwd', join('etc', 'passwd')],
    ['app://rozgar/.', 'index.html'],
  ])('%s stays inside the root', (url, rel) => {
    expect(resolveAppPath('/r', url)).toBe(join('/r', rel));
  });
});

describe('mimeTypeFor', () => {
  it.each([
    ['index.html', 'text/html; charset=utf-8'],
    ['a.JS', 'text/javascript; charset=utf-8'],
    ['a.css', 'text/css; charset=utf-8'],
    ['a.svg', 'image/svg+xml'],
    ['a.woff2', 'font/woff2'],
    ['a.bin', null],
    ['noext', null],
  ])('%s -> %s', (file, mime) => {
    expect(mimeTypeFor(file)).toBe(mime);
  });
});

describe('createAppProtocolHandler', () => {
  it('serves index.html with CSP, MIME and nosniff', async () => {
    const res = await get('app://rozgar/');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('content-security-policy')).toBe(csp);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await res.text()).toContain('<title>Rozgar</title>');
  });

  it('serves assets with their MIME type', async () => {
    const js = await get('app://rozgar/assets/index-abc.js');
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toMatch(/^text\/javascript/);
    const css = await get('app://rozgar/assets/index-abc.css');
    expect(css.headers.get('content-type')).toMatch(/^text\/css/);
  });

  it('HEAD has no body; other methods are refused', async () => {
    const head = await get('app://rozgar/index.html', 'HEAD');
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    expect((await get('app://rozgar/index.html', 'POST')).status).toBe(403);
  });

  it('refuses unknown file types, directories and missing files', async () => {
    expect((await get('app://rozgar/assets/data.bin')).status).toBe(403);
    expect((await get('app://rozgar/missing.js')).status).toBe(404);
    expect((await get('app://rozgar/assets')).status).toBe(403); // no extension
  });

  it.skipIf(!canSymlink)('refuses symlinks that point outside the root', async () => {
    const r1 = await get('app://rozgar/assets/escape.js');
    expect(r1.status).toBe(403);
    expect(await r1.text()).not.toContain('SECRET');
    const r2 = await get('app://rozgar/up/secret.txt');
    expect(r2.status).toBe(403);
    expect(await r2.text()).not.toContain('SECRET');
  });

  it.each([
    'app://rozgar/%2e%2e/secret.txt',
    'app://rozgar/..%2fsecret.txt',
    'app://rozgar/..%5csecret.txt',
    'app://evil/index.html',
  ])('never serves outside the root: %s', async (url) => {
    const res = await get(url);
    expect(res.status).not.toBe(200);
    expect(await res.text()).not.toContain('SECRET');
  });

  it('error responses carry the CSP too', async () => {
    expect((await get('app://rozgar/missing.js')).headers.get('content-security-policy')).toBe(csp);
  });
});
