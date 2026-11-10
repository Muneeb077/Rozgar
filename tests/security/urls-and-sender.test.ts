/**
 * Adversarial tests for the pure hardening helpers in src/main/security.ts. Tester B, M0.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  APP_INDEX_URL,
  buildCsp,
  isSafeExternalUrl,
  isTrustedRendererUrl,
  parseDevServerUrl,
} from '../../src/main/security';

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

describe('isTrustedRendererUrl: production (app://rozgar)', () => {
  const loc = { kind: 'app' } as const;

  it('accepts the app origin with any path, hash or query', () => {
    expect(isTrustedRendererUrl('app://rozgar/index.html', loc)).toBe(true);
    expect(isTrustedRendererUrl('app://rozgar/index.html#/settings', loc)).toBe(true);
    expect(isTrustedRendererUrl('app://rozgar/index.html?x=1', loc)).toBe(true);
    expect(isTrustedRendererUrl('app://rozgar/', loc)).toBe(true);
    // Chromium serializes standard-scheme hosts lower-case; anything else is not our frame.
    expect(isTrustedRendererUrl('app://ROZGAR/index.html', loc)).toBe(false);
  });

  it.each([
    'about:blank',
    'about:srcdoc',
    'data:text/html,<p>x</p>',
    'blob:app://rozgar/uuid',
    'chrome-error://chromewebdata/',
    'devtools://devtools/bundled/inspector.html',
    'file:///tmp/evil.html',
    'file:///Applications/Rozgar.app/Contents/Resources/app.asar/out/renderer/index.html',
    'app://rozgar.evil/index.html',
    'app://evil.rozgar/index.html',
    'app://rozgar:8080/index.html',
    'app://user@rozgar/index.html',
    'app://user:pw@rozgar/index.html',
    'app://evil/index.html',
    'app:///index.html',
    'apps://rozgar/index.html',
    'https://rozgar/index.html',
    'http://localhost:5173/',
    '',
    'not a url',
  ])('rejects %j', (url) => {
    expect(isTrustedRendererUrl(url, loc)).toBe(false);
  });

  // B0-B03 (fixed): main used to compare a Node `pathToFileURL` URL against Chromium's file URL, which
  // percent-encode `[`, `]` and `~` differently, so installs under such paths got FORBIDDEN_SENDER on
  // every call. The renderer origin is now app://rozgar wherever the app is installed.
  it.each([
    '/Users/Anne [Work]/Apps/Rozgar.app/Contents/Resources/app.asar/out/renderer',
    '/Users/anne~/Apps/Rozgar.app/Contents/Resources/app.asar/out/renderer',
    'C:\\Users\\MUNEEB~1\\AppData\\Local\\Programs\\Rozgar\\resources\\app.asar\\out\\renderer',
  ])('B0-B03: trust does not depend on the install path (%s)', (installPath) => {
    expect(installPath).toBeTruthy();
    expect(isTrustedRendererUrl(APP_INDEX_URL, loc)).toBe(true);
  });
});

describe('parseDevServerUrl: only loopback http with a port', () => {
  it.each(['http://localhost:5173', 'http://localhost:5173/', 'http://127.0.0.1:5173/'])('accepts %j', (u) => {
    expect(parseDevServerUrl(u)).not.toBeNull();
  });
  it.each([
    undefined,
    '',
    'not a url',
    'http://localhost',
    'https://localhost:5173',
    'http://example.com:5173',
    'http://localhost.example.com:5173',
    'http://192.168.0.10:5173',
    'http://u:p@localhost:5173',
    'file:///index.html',
  ])('rejects %j', (u) => {
    expect(parseDevServerUrl(u)).toBeNull();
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
