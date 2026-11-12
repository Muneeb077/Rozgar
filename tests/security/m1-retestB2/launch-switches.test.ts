/**
 * M1 retest B2: bypass attempts against the B1-RB06 allowlist (`src/main/launch-switches.ts`).
 * The packaged-build counterpart is tests/e2e/m1-retestB2-packaged.spec.ts.
 */
import { describe, expect, it } from 'vitest';
import { firstDisallowedSwitch, switchName } from '../../../src/main/launch-switches';

const both = ['darwin', 'win32'] as const;

describe('--user-data-dir', () => {
  it.each(['--user-data-dir=', '--user-data-dir', '-user-data-dir=/tmp/x', '--user-data-dir:/tmp/x', '--user-data-dir =/tmp/x', '--USER-DATA-DIR=/tmp/x', '--user-data-dir=\0'])(
    '%j is refused',
    (arg) => {
      for (const p of both) expect(firstDisallowedSwitch([arg], p)).toBe(arg);
    },
  );
  it('values with "=", spaces, a leading dash or another switch inside are one value and allowed', () => {
    for (const v of ['/tmp/a=b', '/tmp/x --no-sandbox', '--no-sandbox', '/tmp/x\n--gpu-launcher=/tmp/s']) {
      for (const p of both) expect(firstDisallowedSwitch([`--user-data-dir=${v}`], p)).toBeUndefined();
    }
  });
  it('an allowed argument never makes a later disallowed one pass', () => {
    expect(firstDisallowedSwitch(['--user-data-dir=/tmp/a', '-psn_0_1', '--updated', '--gpu-launcher=x'], 'darwin')).toBe('--gpu-launcher=x');
  });
});

describe('-psn_ variants', () => {
  it.each(['-psn_0_1x', '-psn_0_1=--x', '-psn_0_', '-psn__1', '--psn_0_1', '-PSN_0_1', '-psn_0_1\n', '-psn_0_1\n--no-sandbox', '-psn_٠_١', '-psn_0_1 --x'])('%j is refused', (arg) => {
    expect(firstDisallowedSwitch([arg], 'darwin')).toBe(arg);
  });
});

describe('prefixes', () => {
  it('Windows "/" switches are refused on Windows, positional on macOS', () => {
    for (const a of ['/gpu-launcher=x', '/no-sandbox', '/updated', '/user-data-dir=C:\\x']) {
      expect(firstDisallowedSwitch([a], 'win32')).toBe(a);
      expect(firstDisallowedSwitch([a], 'darwin')).toBeUndefined();
    }
  });
  it('unicode dashes are not switch prefixes for Chromium (positional, allowed)', () => {
    for (const a of ['\u2014gpu-launcher=x', '\u2212\u2212no-sandbox', '\uFF0D\uFF0Dno-sandbox', '\u2010\u2010no-sandbox']) {
      expect(firstDisallowedSwitch([a], 'darwin')).toBeUndefined();
    }
  });
  it('the bare "--" and everything after it', () => {
    expect(firstDisallowedSwitch(['--'], 'darwin')).toBe('--');
    expect(firstDisallowedSwitch(['x', '--', 'y'], 'darwin')).toBe('--');
    expect(firstDisallowedSwitch(['-'], 'darwin')).toBe('-');
  });
  it('the log line never echoes a value or control characters', () => {
    expect(switchName('--user-data-dir=/Users/jane/secret')).toBe('--user-data-dir');
    expect(switchName('--x\u001b[31m=1')).toBe('--x?[31m');
    expect(switchName(`--${'a'.repeat(500)}`).length).toBeLessThanOrEqual(66);
  });
});
