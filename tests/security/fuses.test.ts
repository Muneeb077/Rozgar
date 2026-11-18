/**
 * M1-1 Electron fuses (SECURITY §4.4): static checks of the afterPack hook and builder config. The
 * packaged binary itself is checked by tests/e2e/packaged.spec.ts (opt-in).
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { FuseV1Options, FuseVersion } from '@electron/fuses';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..');
const require = createRequire(import.meta.url);
const hook = require(join(root, 'build', 'after-pack.cjs')) as {
  (context: unknown): Promise<void>;
  ROZGAR_FUSES: Record<string | number, unknown>;
};

describe('after-pack fuses', () => {
  it('sets exactly the SECURITY §4.4 fuses (plus file:// privileges off)', () => {
    expect(hook.ROZGAR_FUSES).toEqual({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
    });
  });

  it('is wired as electron-builder afterPack', () => {
    const yml = readFileSync(join(root, 'electron-builder.yml'), 'utf8');
    expect(yml).toMatch(/^afterPack: build\/after-pack\.cjs$/m);
    expect(yml).toMatch(/^npmRebuild: false$/m);
    // M4-2: the hardened runtime stays on for the ad-hoc and the opt-in Developer ID signature.
    expect(yml).toMatch(/^ {2}hardenedRuntime: true$/m);
    expect(yml).not.toMatch(/hardenedRuntime: false/);
  });

  it('packaged builds refuse remote debugging and the mock keychain', () => {
    const main = readFileSync(join(root, 'src', 'main', 'index.ts'), 'utf8');
    for (const sw of ['remote-debugging-port', 'remote-debugging-pipe', 'use-mock-keychain', 'no-sandbox', 'disable-web-security', 'js-flags', 'proxy-server', 'host-rules', 'host-resolver-rules']) {
      expect(main).toContain(`'${sw}'`);
    }
    // B4-B01: not app.isPackaged alone (Electron derives it from the executable's name): the
    // production bundle always refuses; only the e2e / dev bundle, unpackaged, skips the refusals.
    expect(main).toContain('const shippedRules = !__ROZGAR_E2E__ || app.isPackaged;');
    expect(main).toMatch(/const forbiddenSwitch = shippedRules \? refusedPackagedSwitch\(\)/);
    expect(main).toMatch(/const forbiddenEnv = shippedRules && /);
    // B1-RB06: the allowlist runs on the raw argv first, then the denylist on Chromium's parsed line.
    expect(main).toMatch(/firstDisallowedSwitch\(process\.argv\.slice\(1\), process\.platform\)/);
    expect(main).toMatch(/FORBIDDEN_PACKAGED_SWITCHES\.find\(\(s\) => app\.commandLine\.hasSwitch\(s\)\)/);
  });
});
