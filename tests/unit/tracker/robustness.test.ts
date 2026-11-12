/**
 * TrackerService robustness (M1-5 deliverable 3): locked file, corrupt file, `.numbers`, atomic writes,
 * concurrent user edits, configuration problems, and `getTrackerStatus`.
 */
import JSZip from 'jszip';
import { chmodSync, mkdirSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isLockError } from '../../../src/main/tracker/fs';
import { DEFAULT_RETRY_DELAYS_MS, isCloudSyncedPath } from '../../../src/main/tracker';
import { editInExcel, faultyFs, row, service, trackerFolder } from './helpers';

let t: ReturnType<typeof trackerFolder>;
beforeEach(() => {
  t = trackerFolder();
});
afterEach(() => t.cleanup());

const listing = () => readdirSync(t.dir).sort();

describe('file locked / open in Excel', () => {
  it('retries a locked write and succeeds when the lock clears', async () => {
    const { fs, faults } = faultyFs();
    const { svc, sleeps } = service(t.dir, { fs });
    await svc.ensureWorkbook();
    faults.writeFileAtomic.push('EBUSY', 'EBUSY');
    const r = await svc.appendApplied(row());
    expect(r).toMatchObject({ ok: true, value: { appended: true } });
    expect(sleeps).toEqual(DEFAULT_RETRY_DELAYS_MS.slice(0, 2));
  });

  it('gives up with a typed busy result and leaves the file untouched', async () => {
    const { fs, faults } = faultyFs();
    const { svc, sleeps } = service(t.dir, { fs });
    await svc.appendApplied(row());
    const before = readFileSync(t.file);
    faults.writeFileAtomic.push(...Array<string>(10).fill('EBUSY'));
    const r = await svc.appendApplied(row());
    expect(r).toMatchObject({ ok: false, reason: 'busy', path: t.file });
    expect(!r.ok && r.message).toMatch(/open in another program/);
    expect(sleeps).toHaveLength(DEFAULT_RETRY_DELAYS_MS.length);
    expect(readFileSync(t.file).equals(before)).toBe(true);
    expect(listing()).toEqual(['Tracker.xlsx']);
  });

  it('a locked read is retried, then reported as busy', async () => {
    const { fs, faults } = faultyFs();
    const { svc } = service(t.dir, { fs, platform: 'win32' });
    await svc.appendApplied(row());
    faults.readFile.push('EPERM', 'EACCES');
    expect(await svc.readStatuses()).toMatchObject({ ok: true });
    faults.readFile.push(...Array<string>(10).fill('EBUSY'));
    expect(await svc.readStatuses()).toMatchObject({ ok: false, reason: 'busy' });
  });

  it("treats Excel's ~$Tracker.xlsx owner file as busy for writes, but still reads", async () => {
    const { svc } = service(t.dir);
    const a = row();
    await svc.appendApplied(a);
    const before = readFileSync(t.file);
    writeFileSync(join(t.dir, '~$Tracker.xlsx'), 'owner');
    expect(await svc.appendApplied(row())).toMatchObject({ ok: false, reason: 'busy' });
    expect(readFileSync(t.file).equals(before)).toBe(true);
    const r = await svc.readStatuses();
    expect(r.ok && r.value.statuses.get(a.rozgarId)).toBe('Applied');
  });

  it('only Windows maps EPERM/EACCES to a lock; elsewhere they are real permission errors', () => {
    const err = (code: string) => Object.assign(new Error(code), { code });
    expect(isLockError(err('EBUSY'), 'darwin')).toBe(true);
    expect(isLockError(err('EPERM'), 'win32')).toBe(true);
    expect(isLockError(err('EACCES'), 'win32')).toBe(true);
    expect(isLockError(err('EACCES'), 'darwin')).toBe(false);
    expect(isLockError(err('ENOSPC'), 'win32')).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('a real permission error is an io_error, not retried', async () => {
    const { svc, sleeps } = service(t.dir);
    await svc.appendApplied(row());
    chmodSync(t.file, 0o000);
    try {
      expect(await svc.readStatuses()).toMatchObject({ ok: false, reason: 'io_error' });
      expect(sleeps).toEqual([]);
    } finally {
      chmodSync(t.file, 0o600);
    }
  });
});

describe('corrupt file', () => {
  it('backs the file up as Tracker.backup-<date>.xlsx and never overwrites it', async () => {
    const junk = Buffer.from('this is not a zip file');
    writeFileSync(t.file, junk);
    const { svc } = service(t.dir);
    const r = await svc.appendApplied(row());
    expect(r).toMatchObject({ ok: false, reason: 'corrupt', backupPath: join(t.dir, 'Tracker.backup-2026-11-10.xlsx') });
    expect(readFileSync(t.file).equals(junk)).toBe(true);
    expect(readFileSync(join(t.dir, 'Tracker.backup-2026-11-10.xlsx')).equals(junk)).toBe(true);

    // Same content again: the existing backup is reused, not duplicated.
    expect(await svc.readStatuses()).toMatchObject({ ok: false, reason: 'corrupt', backupPath: join(t.dir, 'Tracker.backup-2026-11-10.xlsx') });
    expect(await svc.ensureWorkbook()).toMatchObject({ ok: false, reason: 'corrupt' });
    expect(listing()).toEqual(['Tracker.backup-2026-11-10.xlsx', 'Tracker.xlsx']);

    // Different damage the same day gets its own numbered copy.
    writeFileSync(t.file, Buffer.from('other junk'));
    expect(await svc.readStatuses()).toMatchObject({ backupPath: join(t.dir, 'Tracker.backup-2026-11-10-2.xlsx') });
    expect(listing()).toEqual(['Tracker.backup-2026-11-10-2.xlsx', 'Tracker.backup-2026-11-10.xlsx', 'Tracker.xlsx']);
  });

  it('treats an empty file, a zip that is not a workbook, and a truncated workbook as corrupt', async () => {
    const { svc } = service(t.dir);
    await svc.appendApplied(row());
    const good = readFileSync(t.file);
    const zip = new JSZip();
    zip.file('word/document.xml', '<w:document/>');
    const docx = await zip.generateAsync({ type: 'nodebuffer' });
    for (const bad of [Buffer.alloc(0), docx, good.subarray(0, Math.floor(good.length / 2))]) {
      writeFileSync(t.file, bad);
      const r = await svc.appendApplied(row());
      expect(r).toMatchObject({ ok: false, reason: 'corrupt' });
      expect(readFileSync(t.file).equals(bad)).toBe(true);
    }
  });

  it('refuses to load a file over the size cap', async () => {
    const { svc } = service(t.dir, { maxFileBytes: 1000 });
    writeFileSync(t.file, Buffer.alloc(2000, 1));
    expect(await svc.readStatuses()).toMatchObject({ ok: false, reason: 'too_large' });
    expect(listing()).toEqual(['Tracker.xlsx']);
  });

  it('a folder named Tracker.xlsx is not overwritten', async () => {
    mkdirSync(t.file);
    const { svc } = service(t.dir);
    expect(await svc.appendApplied(row())).toMatchObject({ ok: false, reason: 'corrupt' });
    expect(statSync(t.file).isDirectory()).toBe(true);
  });
});

describe('.numbers next to the tracker', () => {
  it('a newer Tracker.numbers → numbers_detected for read and append, xlsx untouched', async () => {
    const { svc } = service(t.dir);
    await svc.appendApplied(row());
    const before = readFileSync(t.file);
    const past = new Date(Date.now() - 60_000);
    utimesSync(t.file, past, past);
    mkdirSync(join(t.dir, 'Tracker.numbers')); // Numbers documents are packages (folders) on macOS
    for (const r of [await svc.readStatuses(), await svc.appendApplied(row())]) {
      expect(r).toMatchObject({ ok: false, reason: 'numbers_detected' });
      expect(!r.ok && r.message).toMatch(/Export To → Excel/);
    }
    expect(readFileSync(t.file).equals(before)).toBe(true);
    expect((await svc.getTrackerStatus()).problem?.reason).toBe('numbers_detected');
  });

  it('only Tracker.numbers (the xlsx is gone) → numbers_detected and no new xlsx is created', async () => {
    writeFileSync(join(t.dir, 'Tracker.numbers'), 'numbers file');
    const { svc } = service(t.dir);
    expect(await svc.appendApplied(row())).toMatchObject({ ok: false, reason: 'numbers_detected' });
    expect(await svc.ensureWorkbook()).toMatchObject({ ok: false, reason: 'numbers_detected' });
    expect(listing()).toEqual(['Tracker.numbers']);
  });

  it('an older Tracker.numbers is only a warning', async () => {
    const { svc } = service(t.dir);
    await svc.appendApplied(row());
    const numbers = join(t.dir, 'Tracker.numbers');
    writeFileSync(numbers, 'old export');
    const past = new Date(Date.now() - 3600_000);
    utimesSync(numbers, past, past);
    const r = await svc.appendApplied(row());
    expect(r).toMatchObject({ ok: true, value: { appended: true } });
    expect(r.ok && r.warnings.map((w) => w.code)).toEqual(['numbers_file_present']);
  });
});

describe('atomic writes', () => {
  it('leaves no temp files behind, on success or on failure', async () => {
    const { fs, faults } = faultyFs();
    const { svc } = service(t.dir, { fs });
    await svc.appendApplied(row());
    faults.writeFileAtomic.push(...Array<string>(10).fill('EBUSY'));
    await svc.appendApplied(row());
    expect(listing()).toEqual(['Tracker.xlsx']);
  });

  it.skipIf(process.platform === 'win32')('keeps the permissions the user gave the file', async () => {
    const { svc } = service(t.dir);
    await svc.appendApplied(row());
    chmodSync(t.file, 0o644);
    await svc.appendApplied(row());
    expect(statSync(t.file).mode & 0o777).toBe(0o644);
  });

  it('re-reads instead of clobbering a save the user made between our read and our write', async () => {
    const { fs, faults } = faultyFs();
    const { svc } = service(t.dir, { fs });
    const a = row();
    await svc.appendApplied(a);
    faults.afterRead = () =>
      editInExcel(t.file, (ws) => {
        ws.getCell('F2').value = 'Interview';
        ws.getCell('H2').value = 'user note';
      });
    const b = row();
    expect(await svc.appendApplied(b)).toMatchObject({ ok: true, value: { appended: true, row: 3 } });
    const r = await svc.readStatuses();
    expect(r.ok && Object.fromEntries(r.value.statuses)).toEqual({ [a.rozgarId]: 'Interview', [b.rozgarId]: 'Applied' });
  });
});

describe('configuration', () => {
  it('no folder configured → not_configured', async () => {
    const { svc } = service(null);
    expect(await svc.appendApplied(row())).toMatchObject({ ok: false, reason: 'not_configured', path: null });
    expect(await svc.readStatuses()).toMatchObject({ ok: false, reason: 'not_configured' });
    expect(await svc.getTrackerStatus()).toMatchObject({ configured: false, path: null, problem: { reason: 'not_configured' } });
  });

  it('a missing, relative or non-folder path → folder_missing (and is never created)', async () => {
    for (const folder of [join(t.dir, 'gone'), 'relative/folder', join(t.dir, 'file.txt')]) {
      writeFileSync(join(t.dir, 'file.txt'), '');
      const { svc } = service(folder);
      expect(await svc.appendApplied(row())).toMatchObject({ ok: false, reason: 'folder_missing' });
    }
    expect(listing()).toEqual(['file.txt']);
  });

  it('a missing Tracker.xlsx on read-back → not_found (nothing is created by a read)', async () => {
    const { svc } = service(t.dir);
    expect(await svc.readStatuses()).toMatchObject({ ok: false, reason: 'not_found' });
    expect(listing()).toEqual([]);
  });

  it('rejects invalid rows with a typed result', async () => {
    const { svc } = service(t.dir);
    for (const bad of [
      row({ rozgarId: '=cmd' }),
      row({ rozgarId: 'has space' }),
      row({ appliedAt: 'yesterday' }),
      { ...row(), company: undefined } as unknown as ReturnType<typeof row>,
    ]) {
      expect(await svc.appendApplied(bad)).toMatchObject({ ok: false, reason: 'invalid_row' });
    }
    expect(listing()).toEqual([]);
  });
});

describe('getTrackerStatus', () => {
  it('reports path, row count, last sync and warnings', async () => {
    const { svc } = service(t.dir);
    expect(await svc.getTrackerStatus()).toMatchObject({
      configured: true,
      folder: t.dir,
      path: t.file,
      exists: false,
      rowCount: null,
      lastSyncAt: null,
      problem: { reason: 'not_found' },
    });
    await svc.appendApplied(row());
    await svc.appendApplied(row());
    await editInExcel(t.file, (ws) => {
      ws.getCell('B6').value = 'typed by hand';
    });
    const s = await svc.getTrackerStatus();
    expect(s).toMatchObject({ exists: true, rowCount: 3, lastSyncAt: '2026-11-10T15:30:00.000Z', problem: null });
    expect(s.warnings.map((w) => w.code)).toEqual(['unrecognised_rows']);
  });

  it('warns when the folder is synced to a cloud drive', async () => {
    const cloud = join(t.dir, 'Library', 'CloudStorage', 'Dropbox');
    mkdirSync(cloud, { recursive: true });
    const { svc } = service(cloud);
    const r = await svc.appendApplied(row());
    expect(r.ok && r.warnings.map((w) => w.code)).toEqual(['cloud_synced_folder']);
    expect((await svc.getTrackerStatus()).warnings.map((w) => w.code)).toContain('cloud_synced_folder');
  });

  it('recognises common cloud-drive paths', () => {
    for (const p of [
      '/Users/a/Library/Mobile Documents/com~apple~CloudDocs/Jobs',
      '/Users/a/Library/CloudStorage/OneDrive-Personal/Jobs',
      '/Users/a/Dropbox/Jobs',
      'C:\\Users\\a\\OneDrive\\Documents',
      'G:\\My Drive\\Jobs',
    ]) {
      expect(isCloudSyncedPath(p), p).toBe(true);
    }
    expect(isCloudSyncedPath('/Users/a/Documents/Jobs')).toBe(false);
    expect(isCloudSyncedPath('C:\\Users\\a\\Documents')).toBe(false);
  });
});
