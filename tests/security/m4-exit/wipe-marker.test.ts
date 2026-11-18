/**
 * M4 exit check, B4-B06 variants: the "wipe pending" marker that makes a start finish an interrupted
 * wipe. Hostile / odd markers (symlink, directory, dangling link), symlinked userData entries, and a
 * marker that cannot be removed.
 */
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WIPE_PENDING_FILE, clearWipePending, markWipePending, resumePendingWipe, wipePending } from '../../../src/main/db/wipe';

let root: string;
let ud: string;
let outside: string;

const seedProfile = () => {
  mkdirSync(join(ud, 'data'), { recursive: true });
  writeFileSync(join(ud, 'data', 'rozgar.db'), 'db');
  writeFileSync(join(ud, 'db.key.enc'), 'k');
  writeFileSync(join(ud, 'secrets.enc.json'), '{}');
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rozgar-m4-exit-wipe-'));
  ud = join(root, 'userData');
  outside = join(root, 'outside');
  mkdirSync(ud);
  mkdirSync(outside);
  writeFileSync(join(outside, 'keep.txt'), 'user file');
});

afterEach(() => {
  try {
    chmodSync(ud, 0o700);
  } catch {
    // gone
  }
  rmSync(root, { recursive: true, force: true });
});

describe('B4-B06 variants: wipe-pending marker', () => {
  it('a marker that is a symlink to a directory outside userData: the wipe removes the link, never the target', async () => {
    seedProfile();
    symlinkSync(outside, join(ud, WIPE_PENDING_FILE));
    expect(wipePending(ud)).toBe(true);
    await resumePendingWipe(ud, { gmailTokenFile: join(ud, 'gmail-token.enc') });
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('user file');
    expect(existsSync(join(ud, WIPE_PENDING_FILE))).toBe(false);
    expect(existsSync(join(ud, 'db.key.enc'))).toBe(false);
  });

  it('a dangling symlink marker still counts as pending (fails closed toward finishing the wipe) and is removed', async () => {
    seedProfile();
    symlinkSync(join(root, 'nowhere'), join(ud, WIPE_PENDING_FILE));
    expect(wipePending(ud)).toBe(true);
    await resumePendingWipe(ud, { gmailTokenFile: join(ud, 'gmail-token.enc') });
    expect(() => lstatSync(join(ud, WIPE_PENDING_FILE))).toThrow();
  });

  it('symlinked userData entries (data/, logs/) pointing outside: only the links go', async () => {
    seedProfile();
    rmSync(join(ud, 'data'), { recursive: true });
    symlinkSync(outside, join(ud, 'data'));
    symlinkSync(outside, join(ud, 'logs'));
    symlinkSync(join(outside, 'keep.txt'), join(ud, 'some-file'));
    markWipePending(ud);
    await resumePendingWipe(ud, { gmailTokenFile: join(ud, 'gmail-token.enc') });
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('user file');
    expect(existsSync(join(ud, 'data'))).toBe(false);
    expect(existsSync(join(ud, 'some-file'))).toBe(false);
  });

  it('the marker is written owner-only and holds only a timestamp', () => {
    expect(markWipePending(ud, new Date('2026-11-18T00:00:00.000Z'))).toBe(true);
    const f = join(ud, WIPE_PENDING_FILE);
    expect(lstatSync(f).mode & 0o777).toBe(0o600);
    expect(readFileSync(f, 'utf8')).toBe('2026-11-18T00:00:00.000Z\n');
    clearWipePending(ud);
    expect(wipePending(ud)).toBe(false);
  });

  it('no marker: no wipe at start (wipePending false on a fresh / missing userData)', () => {
    expect(wipePending(ud)).toBe(false);
    expect(wipePending(join(root, 'missing'))).toBe(false);
  });

  it('a userData that cannot be listed counts the marker as present only if lstat fails with something other than ENOENT', () => {
    // userData without search permission: lstat of the marker fails with EACCES -> "pending".
    seedProfile();
    chmodSync(ud, 0o000);
    const pending = wipePending(ud);
    chmodSync(ud, 0o700);
    // Documented behaviour ("a marker that cannot be checked counts as present"): finish the wipe.
    expect(pending).toBe(true);
  });
});
