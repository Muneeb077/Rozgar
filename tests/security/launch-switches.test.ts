/**
 * B1-RB06: packaged builds accept only an allowlist of launch switches.
 */
import { describe, expect, it } from 'vitest';
import { ALLOWED_PACKAGED_SWITCHES, firstDisallowedSwitch, switchName } from '../../src/main/launch-switches';

describe('packaged launch-switch allowlist', () => {
  it('a normal launch is accepted (Finder/Dock/Start menu pass nothing, LaunchServices may pass -psn_*)', () => {
    for (const platform of ['darwin', 'win32'] as const) {
      expect(firstDisallowedSwitch([], platform)).toBeUndefined();
      expect(firstDisallowedSwitch(['-psn_0_123456'], platform)).toBeUndefined();
      expect(firstDisallowedSwitch(['--updated'], platform)).toBeUndefined();
      expect(firstDisallowedSwitch(['--user-data-dir=/tmp/x y'], platform)).toBeUndefined();
      // Positional arguments are inert.
      expect(firstDisallowedSwitch(['C:\\Users\\me\\resume.pdf', 'file.txt'], platform)).toBeUndefined();
    }
  });

  it.each([
    '--gpu-launcher=/tmp/x.sh',
    '--disable-gpu-sandbox',
    '--in-process-gpu',
    '--single-process',
    '--renderer-cmd-prefix=/tmp/x',
    '--utility-cmd-prefix=/tmp/x',
    '--browser-subprocess-path=/tmp/x',
    '--allow-file-access-from-files',
    '--no-sandbox',
    '--NO-SANDBOX',
    '--no_sandbox',
    '-no-sandbox',
    '--remote-debugging-port=9222',
    '--remote-debugging-pipe',
    '--use-mock-keychain',
    '--inspect=9229',
    '--inspect-brk',
    '-e',
    '--js-flags=--allow-natives-syntax',
    '--ignore-certificate-errors',
    '--disable-site-isolation-trials',
    '--log-net-log=/tmp/n.json',
    '--enable-logging',
    '--v=1',
    '--user-data-dir',
    '--user-data-dir=',
    '-psn_x',
    '--updated=1',
    '--',
    '-',
  ])('%s is refused', (sw) => {
    expect(firstDisallowedSwitch([sw], 'darwin')).toBe(sw);
    expect(firstDisallowedSwitch(['--user-data-dir=/tmp/a', sw], 'win32')).toBe(sw);
  });

  it('switches after a bare "--" are still checked', () => {
    expect(firstDisallowedSwitch(['file', '--', '--gpu-launcher=x'], 'darwin')).toBe('--');
  });

  it('Windows "/switch" spellings are refused on Windows only (Chromium parses them there)', () => {
    expect(firstDisallowedSwitch(['/no-sandbox'], 'win32')).toBe('/no-sandbox');
    expect(firstDisallowedSwitch(['/gpu-launcher=x'], 'win32')).toBe('/gpu-launcher=x');
    expect(firstDisallowedSwitch(['/Users/me/file.pdf'], 'darwin')).toBeUndefined();
  });

  it('the log line names the switch without its value', () => {
    expect(switchName('--gpu-launcher=/Users/me/secret.sh')).toBe('--gpu-launcher');
    expect(switchName('/no-sandbox')).toBe('/no-sandbox');
    expect(switchName('-e')).toBe('--e');
  });

  it('the list stays small and anchored', () => {
    expect(ALLOWED_PACKAGED_SWITCHES).toHaveLength(3);
    for (const s of ALLOWED_PACKAGED_SWITCHES) expect(s.pattern.source).toMatch(/^\^.*\$$/);
  });
});
