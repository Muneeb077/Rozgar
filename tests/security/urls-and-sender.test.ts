/**
 * Adversarial tests for the pure hardening helpers in src/main/security.ts. Tester B, M0.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildCsp, isSafeExternalUrl, isTrustedRendererUrl } from '../../src/main/security';

const root = join(import.meta.dirname, '..', '..');

describe('isSafeExternalUrl: only plain https reaches shell.openExternal', () => {
  it.each([
    'javascript:alert(1)',
    'JAVASCRIPT:alert(1)',
    ' javascript:alert(1)',
    '\tjavascript:alert(1)',
    'java\nscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'blob:https://example.com/uuid',
    'file:///etc/passwd',
    'file://attacker.example/share/x.exe',
    '\\\\attacker.example\\share\\x.exe',
    'smb://attacker.example/share',
    'ms-msdt:/id PCWDiagnostic',
    'search-ms:query=x',
    'vscode://file/etc/passwd',
    'x-apple.systempreferences:com.apple.preference',
    'mailto:victim@example.com',
    'ftp://example.com',
    'http://example.com',
    'ws://example.com',
    'chrome://settings',
    'devtools://devtools/bundled/inspector.html',
    'about:blank',
    'https://user:pass@example.com',
    'https://user@example.com',
    'https://:pass@example.com',
    'https:',
    'https://',
    '//example.com',
    '/relative/path',
    '',
  ])('rejects %j', (url) => {
    expect(isSafeExternalUrl(url)).toBe(false);
  });

  it.each([
    'https://example.com',
    'HTTPS://EXAMPLE.COM/Path',
    ' https://example.com', // URL parser trims leading C0/space
    'https://xn--80ak6aa92e.com/', // IDN is handed over in punycode form
    'https://аpple.com/', // Cyrillic 'а' -> serialized as punycode by the URL parser
  ])('accepts %j (plain https)', (url) => {
    expect(isSafeExternalUrl(url)).toBe(true);
  });

  it('IDN hosts are normalized to punycode before being opened', () => {
    expect(new URL('https://аpple.com/').hostname.startsWith('xn--')).toBe(true);
  });
});

describe('isTrustedRendererUrl: production (file:)', () => {
  const indexPath = '/Applications/Rozgar.app/Contents/Resources/app.asar/out/renderer/index.html';
  const loc = { kind: 'file', fileUrl: pathToFileURL(indexPath).href } as const;

  it('accepts the bundled index.html with hash or query', () => {
    expect(isTrustedRendererUrl(`file://${indexPath}`, loc)).toBe(true);
    expect(isTrustedRendererUrl(`file://${indexPath}#/settings`, loc)).toBe(true);
    expect(isTrustedRendererUrl(`file://${indexPath}?x=1`, loc)).toBe(true);
  });

  it.each([
    'about:blank',
    'about:srcdoc',
    'data:text/html,<p>x</p>',
    `blob:file://${indexPath}`,
    'chrome-error://chromewebdata/',
    'devtools://devtools/bundled/inspector.html',
    'file:///tmp/evil.html',
    `file://${indexPath}.evil.html`,
    `file://${indexPath}/../evil.html`,
    `file://${indexPath.replace('index.html', 'other.html')}`,
    `file://${indexPath.replace('/out/renderer/', '/out/renderer/sub/')}`,
    `file://attacker.example${indexPath}`, // UNC / remote host
    `file://localhost${indexPath}x`,
    `https://example.com${indexPath}`,
    `http://localhost:5173/`,
    '',
    'not a url',
  ])('rejects %j', (url) => {
    expect(isTrustedRendererUrl(url, loc)).toBe(false);
  });

  it('dot segments and encoded dots cannot escape to another file', () => {
    expect(
      isTrustedRendererUrl(`file://${indexPath.replace('/renderer/', '/renderer/x/../')}`, loc),
    ).toBe(true); // normalizes to the same file
    expect(
      isTrustedRendererUrl(`file://${indexPath.replace('/renderer/index.html', '/renderer/%2e%2e/evil.html')}`, loc),
    ).toBe(false);
  });

  // B0-B03: main computes the expected URL with Node's pathToFileURL, but the frame URL comes from
  // Chromium's file-path-to-URL conversion. They percent-encode `[`, `]` and `~` differently, so when
  // the install path contains one of them every IPC call is rejected with FORBIDDEN_SENDER (fail-closed,
  // but the app is unusable). Seen live in e2e with directories "w9 [b]" and "w8 ~tilde".
  it.fails.each([
    ['/Users/Anne [Work]/Apps/Rozgar.app/Contents/Resources/app.asar/out/renderer/index.html', '[', '['],
    ['/Users/anne~/Apps/Rozgar.app/Contents/Resources/app.asar/out/renderer/index.html', '~', '~'],
  ])('B0-B03: trusts its own page when the path contains special characters (%s)', (path, ch, chromiumForm) => {
    const expected = { kind: 'file', fileUrl: pathToFileURL(path).href } as const;
    // How Chromium serializes the same path (it leaves `[`, `]`, `~` unescaped; spaces become %20).
    const chromiumUrl =
      'file://' +
      path
        .split('/')
        .map((seg) => encodeURIComponent(seg).replaceAll('%5B', '[').replaceAll('%5D', ']'))
        .join('/');
    expect(chromiumUrl).toContain(chromiumForm);
    expect(ch).toBeTruthy();
    expect(isTrustedRendererUrl(chromiumUrl, expected)).toBe(true);
  });
});

describe('isTrustedRendererUrl: development', () => {
  const dev = { kind: 'dev', origin: 'http://localhost:5173' } as const;
  it.each([
    'http://localhost:5173.attacker.example/',
    'http://localhost.attacker.example:5173/',
    'https://localhost:5173/',
    'http://127.0.0.1:5173/',
    'ws://localhost:5173/',
    'file:///index.html',
    'about:blank',
    'data:text/html,x',
  ])('rejects %j', (url) => {
    expect(isTrustedRendererUrl(url, dev)).toBe(false);
  });
});

describe('CSP', () => {
  it('production policy blocks every exfiltration/injection directive it can', () => {
    const csp = buildCsp({ delivery: 'header' });
    const directives: Record<string, string[]> = Object.fromEntries(
      csp.split(';').map((d): [string, string[]] => {
        const [name = '', ...values] = d.trim().split(/\s+/);
        return [name, values];
      }),
    );
    expect(directives['default-src']).toEqual(["'self'"]);
    expect(directives['script-src']).toEqual(["'self'"]);
    expect(directives['connect-src']).toEqual(["'self'"]);
    expect(directives['object-src']).toEqual(["'none'"]);
    expect(directives['base-uri']).toEqual(["'none'"]);
    expect(directives['form-action']).toEqual(["'none'"]);
    expect(directives['frame-src']).toEqual(["'none'"]);
    expect(directives['frame-ancestors']).toEqual(["'none'"]);
    expect(csp).not.toMatch(/unsafe-|\*|https?:|wss?:|blob:/);
  });

  it('a dev origin never adds unsafe-eval or a wildcard', () => {
    const csp = buildCsp({ devServerOrigin: 'http://localhost:5173' });
    expect(csp).not.toMatch(/unsafe-eval|\*/);
  });

  it('built out/renderer/index.html (if present) carries the production policy, not the dev one', () => {
    let html: string;
    try {
      html = readFileSync(join(root, 'out/renderer/index.html'), 'utf8');
    } catch {
      return; // not built in this run; e2e covers the built page
    }
    const meta = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1];
    expect(meta).toBe(buildCsp());
    expect(html).not.toContain('%ROZGAR_CSP%');
    expect(html).not.toMatch(/localhost|127\.0\.0\.1|unsafe-inline/);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/); // no inline scripts
  });
});
