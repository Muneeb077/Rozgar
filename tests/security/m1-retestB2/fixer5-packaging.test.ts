/**
 * Fixer 5 regressions for B1-RB2-05: hardened-runtime ad-hoc signature (build/after-pack.cjs) and the
 * packaged environment-variable refusal (src/main/launch-switches.ts). The packaged behaviour itself
 * is covered by tests/e2e/m1-retestB2-packaged.spec.ts (ROZGAR_PACKAGED_EXE).
 */
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FORBIDDEN_PACKAGED_ENV, firstForbiddenEnv } from '../../../src/main/launch-switches';

const require = createRequire(import.meta.url);
const hook = require(join(process.cwd(), 'build', 'after-pack.cjs')) as {
  HARDENED_ENTITLEMENTS: Record<string, boolean>;
  adHocHardenedSignArgs(app: string, ent: string): string[];
  entitlementsPlist(e: Record<string, boolean>): string;
};

describe('B1-RB2-05: ad-hoc signature with the hardened runtime', () => {
  it('signs ad hoc with --options runtime and the entitlements file', () => {
    const args = hook.adHocHardenedSignArgs('/x/Rozgar.app', '/t/e.plist');
    expect(args.join(' ')).toContain('--sign - --options runtime --entitlements /t/e.plist');
    expect(args.at(-1)).toBe('/x/Rozgar.app');
  });
  it('grants only what V8 needs plus library validation off; never DYLD env vars', () => {
    const plist0 = () => hook.entitlementsPlist(hook.HARDENED_ENTITLEMENTS);
    expect(Object.keys(hook.HARDENED_ENTITLEMENTS).sort()).toEqual([
      'com.apple.security.cs.allow-jit',
      'com.apple.security.cs.disable-library-validation',
    ]);
    // B4-B07: no W+X memory without MAP_JIT.
    expect(plist0()).not.toContain('allow-unsigned-executable-memory');
    const plist = hook.entitlementsPlist(hook.HARDENED_ENTITLEMENTS);
    expect(plist).toContain('<key>com.apple.security.cs.allow-jit</key>\n  <true/>');
    expect(plist).not.toContain('allow-dyld-environment-variables');
  });
});

describe('B1-RB2-05: packaged builds refuse debugging environment variables', () => {
  it.each(['ELECTRON_ENABLE_LOGGING', 'ELECTRON_LOG_FILE', 'NODE_V8_COVERAGE', 'NODE_DEBUG', 'SSLKEYLOGFILE', 'NODE_TLS_REJECT_UNAUTHORIZED'])('%s (even empty)', (name) => {
    expect(firstForbiddenEnv({ PATH: '/usr/bin', [name]: '' })).toBe(name);
  });
  it('a normal environment passes; ignored-by-fuse variables are not refused', () => {
    expect(firstForbiddenEnv({ PATH: '/usr/bin', HOME: '/Users/x', NODE_OPTIONS: '--inspect', ELECTRON_RUN_AS_NODE: '1', NODE_EXTRA_CA_CERTS: '/x' })).toBeUndefined();
    expect(FORBIDDEN_PACKAGED_ENV).not.toContain('NODE_OPTIONS');
  });
});
