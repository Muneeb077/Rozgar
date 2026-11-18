/**
 * M4-1: artifact retention (SECURITY §4.1). Fake clock + temp dirs: boundaries at 89 / 90 / 91 days,
 * in-progress applications protected by their last change, symlinks never followed, nothing outside
 * the artifacts directory touched, owner-only permissions of what stays.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ApplicationStatus } from '../../../src/shared/contracts';
import { createRetention, DAY_MS, effectiveRetentionDays, isExpired, sweepArtifacts, type RetentionApplication, type RetentionTimers } from '../../../src/main/retention';

const NOW = new Date('2026-11-17T12:00:00.000Z');
const daysAgo = (d: number, extraMs = 0) => new Date(NOW.getTime() - d * DAY_MS - extraMs);

let root: string;
let artifacts: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rozgar-m4-1-retention-'));
  artifacts = join(root, 'artifacts');
  mkdirSync(artifacts, { mode: 0o700 });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Writes `<artifacts>/<app>/<rev>/<name>` with the given age (mtime). */
function file(app: number | string, rev: string, name: string, age: Date): string {
  const dir = join(artifacts, String(app), rev);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const p = join(dir, name);
  writeFileSync(p, '%PDF-1.7 test', { mode: 0o600 });
  utimesSync(p, age, age);
  return p;
}

const apps = (rows: Record<number, RetentionApplication>) => (id: number) => rows[id] ?? null;
const row = (status: ApplicationStatus, updated: Date): RetentionApplication => ({ status, updatedAt: updated.toISOString() });
const sweep = (lookup: (id: number) => RetentionApplication | null = () => null, retentionDays = 90) => sweepArtifacts({ artifactsDir: artifacts, retentionDays, now: NOW, lookup });

describe('retention boundaries (default 90 days)', () => {
  it('keeps 89 and exactly 90 days, deletes 91 days', () => {
    const d89 = file(1, 'ra', 'Resume.pdf', daysAgo(89));
    const d90 = file(2, 'ra', 'Resume.pdf', daysAgo(90));
    const d91 = file(3, 'ra', 'Resume.pdf', daysAgo(91));
    const r = sweep(apps({ 1: row('Applied', daysAgo(89)), 2: row('Applied', daysAgo(90)), 3: row('Applied', daysAgo(91)) }));
    expect(existsSync(d89)).toBe(true);
    expect(existsSync(d90)).toBe(true);
    expect(existsSync(d91)).toBe(false);
    expect(r.removed).toBe(1);
  });

  it('one millisecond past the limit is expired; the limit itself is not', () => {
    expect(isExpired(daysAgo(90).getTime(), NOW, 90)).toBe(false);
    expect(isExpired(daysAgo(90, 1).getTime(), NOW, 90)).toBe(true);
  });

  it('uses the setting (7..3650), clamped; invalid values fall back to the default', () => {
    const d8 = file(1, 'ra', 'Resume.pdf', daysAgo(8));
    sweep(apps({ 1: row('Rejected', daysAgo(8)) }), 7);
    expect(existsSync(d8)).toBe(false);
    expect(effectiveRetentionDays(1)).toBe(7);
    expect(effectiveRetentionDays(99_999)).toBe(3650);
    expect(effectiveRetentionDays(Number.NaN)).toBe(90);
  });

  it('removes .tex, letter text and other per-application output, and the folders left empty', () => {
    file(4, 'rold', 'resume.tex', daysAgo(120));
    file(4, 'rold', 'Cover Letter.txt', daysAgo(120));
    file(4, 'rold', 'fill.log', daysAgo(120));
    const r = sweep(apps({ 4: row('Interview', daysAgo(120)) }));
    expect(r.removed).toBe(3);
    expect(existsSync(join(artifacts, '4'))).toBe(false);
    expect(existsSync(artifacts)).toBe(true);
  });

  it('a mixed revision keeps its new files and its folder', () => {
    const old = file(5, 'rx', 'old.pdf', daysAgo(200));
    const fresh = file(5, 'rx', 'new.pdf', daysAgo(1));
    sweep(apps({ 5: row('Applied', daysAgo(1)) }));
    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
  });

  it('files of an application without a DB row expire like any other', () => {
    const p = file(77, 'ra', 'Resume.pdf', daysAgo(91));
    sweep();
    expect(existsSync(p)).toBe(false);
  });
});

describe('protected applications', () => {
  for (const status of ['prepared', 'filled'] as const) {
    it(`${status}, changed within the limit: every file is kept, however old`, () => {
      const p = file(10, 'ra', 'Resume.pdf', daysAgo(400));
      const r = sweep(apps({ 10: row(status, daysAgo(89)) }));
      expect(existsSync(p)).toBe(true);
      expect(r.protectedApplications).toBe(1);
    });

    it(`${status}, last changed more than the limit ago: old files go`, () => {
      const p = file(11, 'ra', 'Resume.pdf', daysAgo(400));
      sweep(apps({ 11: row(status, daysAgo(91)) }));
      expect(existsSync(p)).toBe(false);
    });
  }

  it('an approved draft (prepared + approved revision) is protected the same way', () => {
    const p = file(12, 'ra', 'Resume.pdf', daysAgo(95));
    sweep(apps({ 12: row('prepared', daysAgo(2)) }));
    expect(existsSync(p)).toBe(true);
  });

  it('submitted / closed statuses are not protected', () => {
    for (const [i, status] of (['queued', 'Applied', 'Interview', 'Rejected', 'Offer', 'Withdrawn', 'No response'] as const).entries()) {
      file(20 + i, 'ra', 'Resume.pdf', daysAgo(91));
      sweep(apps({ [20 + i]: row(status, daysAgo(1)) }));
      expect(existsSync(join(artifacts, String(20 + i))), status).toBe(false);
    }
  });
});

describe('safety', () => {
  it('never follows a symlinked application folder, revision folder or file (and keeps the link)', () => {
    const outside = join(root, 'outside');
    mkdirSync(outside);
    const victim = join(outside, 'precious.pdf');
    writeFileSync(victim, 'keep me');
    utimesSync(victim, daysAgo(500), daysAgo(500));
    symlinkSync(outside, join(artifacts, '30'));
    file(31, 'ra', 'keep.txt', daysAgo(1));
    symlinkSync(outside, join(artifacts, '31', 'rlink'));
    symlinkSync(victim, join(artifacts, '31', 'ra', 'link.pdf'));
    const r = sweep(apps({ 30: row('Applied', daysAgo(500)), 31: row('Applied', daysAgo(500)) }));
    expect(existsSync(victim)).toBe(true);
    expect(readdirSync(join(artifacts, '31'))).toEqual(expect.arrayContaining(['rlink', 'ra']));
    expect(existsSync(join(artifacts, '31', 'ra', 'link.pdf'))).toBe(true);
    expect(r.skippedLinks).toBe(3);
  });

  it('a symlinked artifacts directory is not swept at all', () => {
    const real = join(root, 'real');
    mkdirSync(join(real, '1', 'ra'), { recursive: true });
    const p = join(real, '1', 'ra', 'Resume.pdf');
    writeFileSync(p, 'x');
    utimesSync(p, daysAgo(500), daysAgo(500));
    const link = join(root, 'linked-artifacts');
    symlinkSync(real, link);
    const r = sweepArtifacts({ artifactsDir: link, retentionDays: 90, now: NOW, lookup: () => null });
    expect(existsSync(p)).toBe(true);
    expect(r.removed).toBe(0);
  });

  it('never touches anything outside the artifacts dir or non-application entries inside it', () => {
    const db = join(root, 'data', 'rozgar.db');
    mkdirSync(join(root, 'data'));
    writeFileSync(db, 'db');
    utimesSync(db, daysAgo(900), daysAgo(900));
    const tracker = join(root, 'Tracker.xlsx');
    writeFileSync(tracker, 'xlsx');
    utimesSync(tracker, daysAgo(900), daysAgo(900));
    const stray = join(artifacts, 'README.txt');
    writeFileSync(stray, 'x');
    utimesSync(stray, daysAgo(900), daysAgo(900));
    mkdirSync(join(artifacts, 'not-an-app'));
    const odd = join(artifacts, 'not-an-app', 'x.pdf');
    writeFileSync(odd, 'x');
    utimesSync(odd, daysAgo(900), daysAgo(900));
    sweep();
    for (const p of [db, tracker, stray, odd]) expect(existsSync(p), p).toBe(true);
  });

  it.runIf(process.platform !== 'win32')('owner-only permissions of what stays are unchanged', () => {
    file(40, 'ra', 'old.pdf', daysAgo(100));
    const fresh = file(40, 'ra', 'new.pdf', daysAgo(1));
    sweep();
    expect(statSync(artifacts).mode & 0o777).toBe(0o700);
    expect(statSync(join(artifacts, '40')).mode & 0o777).toBe(0o700);
    expect(statSync(fresh).mode & 0o777).toBe(0o600);
  });

  it('a missing artifacts directory is a no-op', () => {
    rmSync(artifacts, { recursive: true });
    expect(sweep()).toEqual({ removed: 0, protectedApplications: 0, skippedLinks: 0, failed: 0 });
  });
});

describe('createRetention (start-up + daily)', () => {
  class FakeTimers implements RetentionTimers {
    queue: { id: number; ms: number; fn: () => void }[] = [];
    seq = 0;
    setTimeout = (fn: () => void, ms: number) => {
      const id = ++this.seq;
      this.queue.push({ id, ms, fn });
      return id;
    };
    clearTimeout = (h: unknown) => {
      this.queue = this.queue.filter((t) => t.id !== h);
    };
    fire() {
      const t = this.queue.shift();
      t?.fn();
    }
  }

  it('runs at start, then once a day, reading the setting each time; stop cancels', () => {
    let now = NOW;
    let days = 90;
    const timers = new FakeTimers();
    const p = file(50, 'ra', 'Resume.pdf', daysAgo(30));
    const r = createRetention({ artifactsDir: artifacts, retentionDays: () => days, lookup: () => null, now: () => now, timers });
    r.start();
    expect(existsSync(p)).toBe(true);
    expect(timers.queue).toHaveLength(1);
    expect(timers.queue[0]!.ms).toBe(DAY_MS);
    // A day later, with a shorter limit, the file goes.
    now = new Date(NOW.getTime() + DAY_MS);
    days = 7;
    timers.fire();
    expect(existsSync(p)).toBe(false);
    expect(timers.queue).toHaveLength(1);
    r.stop();
    expect(timers.queue).toHaveLength(0);
    expect(r.runNow()).toBeNull();
  });

  it('a failing lookup (closed DB) never throws out of a pass', () => {
    file(60, 'ra', 'Resume.pdf', daysAgo(1));
    const r = createRetention({
      artifactsDir: artifacts,
      retentionDays: () => 90,
      lookup: () => {
        throw new Error('db closed');
      },
      now: () => NOW,
      timers: new FakeTimers(),
    });
    expect(r.runNow()).toBeNull();
  });
});
