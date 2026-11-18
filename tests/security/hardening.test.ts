import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildCsp, isSafeExternalUrl, isTrustedRendererUrl } from '../../src/main/security';
import { channels } from '../../src/shared/contracts';

const root = join(import.meta.dirname, '..', '..');

describe('CSP (SECURITY §4.4)', () => {
  it('production policy is self-only with no inline or eval', () => {
    const csp = buildCsp();
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain('frame-ancestors'); // ignored in <meta>; sent as a header instead
    expect(buildCsp({ delivery: 'header' })).toContain("frame-ancestors 'none'");
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|https?:|ws:/);
  });

  it('dev policy only adds the dev server origin and its websocket', () => {
    const csp = buildCsp({ devServerOrigin: 'http://localhost:5173' });
    expect(csp).toContain("script-src 'self' http://localhost:5173");
    expect(csp).toContain('ws://localhost:5173');
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
  });

  it('index.html carries the CSP placeholder', () => {
    const html = readFileSync(join(root, 'src/renderer/index.html'), 'utf8');
    expect(html).toContain('http-equiv="Content-Security-Policy" content="%ROZGAR_CSP%"');
  });
});

describe('external links', () => {
  it.each([
    ['https://example.com/job', true],
    ['http://example.com', false],
    ['file:///etc/passwd', false],
    ['javascript:alert(1)', false],
    ['smb://host/share', false],
    ['https://user:pass@example.com', false],
    ['not a url', false],
  ])('%s -> %s', (url, expected) => {
    expect(isSafeExternalUrl(url)).toBe(expected);
  });
});

describe('trusted renderer URL', () => {
  const prod = { kind: 'app' } as const;
  it('accepts only the app://rozgar origin in production', () => {
    expect(isTrustedRendererUrl('app://rozgar/index.html#/x', prod)).toBe(true);
    expect(isTrustedRendererUrl('file:///Applications/Rozgar.app/out/renderer/index.html', prod)).toBe(false);
    expect(isTrustedRendererUrl('file:///tmp/evil.html', prod)).toBe(false);
    expect(isTrustedRendererUrl('https://evil.example/index.html', prod)).toBe(false);
  });
  it('accepts only the dev server origin in development', () => {
    const dev = { kind: 'dev', origin: 'http://localhost:5173' } as const;
    expect(isTrustedRendererUrl('http://localhost:5173/', dev)).toBe(true);
    expect(isTrustedRendererUrl('http://localhost:5174/', dev)).toBe(false);
  });
});

describe('IPC allowlist', () => {
  it('has no generic run/fetch/fs/shell/eval channels', () => {
    for (const name of Object.keys(channels)) {
      expect(name).not.toMatch(/^(fs|http|shell|exec|eval|node|process)\./);
      expect(name.split('.')[1]).not.toMatch(/^(run|exec|eval|fetch|invoke|send)$/);
    }
  });

  it('main window keeps the hardened webPreferences', () => {
    const main = readFileSync(join(root, 'src/main/index.ts'), 'utf8');
    for (const flag of [
      'sandbox: true',
      'contextIsolation: true',
      'nodeIntegration: false',
      'webSecurity: true',
      'webviewTag: false',
    ]) {
      expect(main).toContain(flag);
    }
    expect(main).toContain("action: 'deny'");
    // B0-B02 / B4-B01: DevTools off whenever the shipped-build rules apply (production bundle or packaged).
    expect(main).toContain('devTools: !shippedRules');
    expect(main).toContain('const shippedRules = !__ROZGAR_E2E__ || app.isPackaged;');
    expect(main).toContain('registerSchemesAsPrivileged'); // B0-B03/B0-B04
    expect(main).not.toContain('loadFile(');
    // B0-B01: navigation and window.open never reach shell.openExternal.
    expect(main).not.toMatch(/will-navigate[^\n]*openExternal|setWindowOpenHandler\([^)]*openExternal/);
    expect(main).toContain('setPermissionRequestHandler');
    expect(main).toContain('app.enableSandbox()');
  });
});
