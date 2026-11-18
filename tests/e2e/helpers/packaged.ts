/**
 * M4-4: helpers for specs that run an installed Rozgar.app (the fused build from the `.dmg`, observed
 * from outside) or the test-only unfused copy made from it by `scripts/release/make-test-build.mjs`.
 * Node only; no app code, no network.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

// @ts-expect-error -- plain .mjs release script without type declarations
import * as guard from '../../../scripts/release/keychain-guard.mjs';

export const KEYCHAIN_SERVICE = 'rozgar Safe Storage';

/**
 * Deletes the `rozgar Safe Storage` login-keychain item (B2-10), but only one this run created:
 * throws when it belongs to an installed Rozgar (scripts/release/keychain-guard.mjs).
 */
export function deleteKeychainItem(): boolean {
  return (guard as { deleteKeychainItem: () => boolean }).deleteKeychainItem();
}

export function keychainItemExists(): boolean {
  if (process.platform !== 'darwin') return false;
  return spawnSync('/usr/bin/security', ['find-generic-password', '-s', KEYCHAIN_SERVICE]).status === 0;
}

/** `pid` and all its descendants. */
export function processTree(root: number): number[] {
  const rows = execFileSync('/bin/ps', ['-ax', '-o', 'pid=,ppid='], { encoding: 'utf8' })
    .split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number))
    .filter((r) => r.length === 2);
  const pids = [root];
  for (let i = 0; i < pids.length; i++) for (const [pid, ppid] of rows) if (ppid === pids[i] && !pids.includes(pid!)) pids.push(pid!);
  return pids;
}

const LOOPBACK = /^(127\.\d+\.\d+\.\d+|\[::1\]|localhost|\*)(:\d+|:\*)?$/;
/** Non-loopback internet sockets of the process tree (lsof NAME column). */
export function foreignSockets(root: number): string[] {
  const r = spawnSync('/usr/sbin/lsof', ['-nP', '-i', '-a', '-p', processTree(root).join(',')], { encoding: 'utf8' });
  return r.stdout
    .split('\n')
    .slice(1)
    .filter(Boolean)
    .map((l) => l.trim().split(/\s+/))
    .map((cols) => cols.slice(8).join(' ').replace(/\s*\([A-Z_]+\)$/, ''))
    .filter((name) => name.split('->').some((end) => !LOOPBACK.test(end.trim())));
}

/** Processes whose command line contains `needle` (e.g. a bundle path). */
export function processesMatching(needle: string): { pid: number; command: string }[] {
  return execFileSync('/bin/ps', ['-ax', '-o', 'pid=,command='], { encoding: 'utf8' })
    .split('\n')
    .filter((l) => l.includes(needle))
    .map((l) => {
      const t = l.trim();
      const i = t.indexOf(' ');
      return { pid: Number(t.slice(0, i)), command: t.slice(i + 1) };
    })
    .filter((p) => p.pid > 0 && p.pid !== process.pid);
}

export async function waitFor(fn: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return fn();
}

export const readAppLog = (userData: string): string => {
  const f = join(userData, 'logs', 'rozgar.log');
  return existsSync(f) ? readFileSync(f, 'utf8') : '';
};

const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');

/** `{ relative path: sha256 }` of every file below `dir` (sorted). */
export function treeDigest(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(dir, p)] = sha256(p);
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

/** The app code of a bundle: `app.asar` and `app.asar.unpacked/**`, hashed. */
export function appCodeDigest(appBundle: string): { asar: string; unpacked: Record<string, string> } {
  const res = join(appBundle, 'Contents', 'Resources');
  return { asar: sha256(join(res, 'app.asar')), unpacked: treeDigest(join(res, 'app.asar.unpacked')) };
}

/** `Rozgar.app` of an executable inside `Rozgar.app/Contents/MacOS/`. */
export const bundleOf = (exe: string): string => exe.replace(/\/Contents\/MacOS\/[^/]+$/, '');
