import { chmodSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createAppPaths,
  ensurePrivateDir,
  makeFilePrivate,
  preparePrivateDirs,
  writePrivateFileAtomic,
} from '../../src/main/paths';
import { tempDir } from '../helpers/security-core';

let tmp: ReturnType<typeof tempDir>;
beforeEach(() => {
  tmp = tempDir('rozgar-paths-');
});
afterEach(() => tmp.cleanup());

describe('app paths', () => {
  it('keeps everything inside userData', () => {
    const p = createAppPaths(tmp.dir);
    for (const v of Object.values(p) as string[]) expect(v.startsWith(tmp.dir)).toBe(true);
    expect(p.dbKeyFile).toBe(join(tmp.dir, 'db.key.enc'));
    expect(p.secretsFile).toBe(join(tmp.dir, 'secrets.enc.json'));
  });
});

describe.skipIf(process.platform === 'win32')('owner-only permissions (POSIX)', () => {
  it('dirs are 0700 and files 0600', () => {
    const p = createAppPaths(join(tmp.dir, 'ud'));
    preparePrivateDirs(p);
    for (const d of [p.userData, p.dataDir, p.logsDir]) expect(statSync(d).mode & 0o777).toBe(0o700);
    writePrivateFileAtomic(p.secretsFile, '{}');
    expect(statSync(p.secretsFile).mode & 0o777).toBe(0o600);
  });

  it('tightens an existing loose dir', () => {
    const d = join(tmp.dir, 'loose');
    ensurePrivateDir(d);
    chmodSync(d, 0o755);
    ensurePrivateDir(d);
    expect(statSync(d).mode & 0o777).toBe(0o700);
  });
});

describe('platform no-ops', () => {
  it('Windows: chmod is skipped (ACLs come from the profile folder)', () => {
    expect(() => makeFilePrivate(join(tmp.dir, 'missing'), 'win32')).not.toThrow();
    expect(() => ensurePrivateDir(join(tmp.dir, 'w'), 'win32')).not.toThrow();
  });
  it('makeFilePrivate ignores a missing file', () => {
    expect(() => makeFilePrivate(join(tmp.dir, 'missing'))).not.toThrow();
  });
});

describe('atomic write', () => {
  it('replaces content and leaves no temp files', () => {
    const f = join(tmp.dir, 'x.json');
    writePrivateFileAtomic(f, 'one');
    writePrivateFileAtomic(f, Buffer.from('two'));
    expect(readFileSync(f, 'utf8')).toBe('two');
    expect(readdirSync(tmp.dir)).toEqual(['x.json']);
  });
});
