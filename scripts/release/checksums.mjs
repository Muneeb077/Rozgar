#!/usr/bin/env node
/**
 * SHA-256 checksums for the release artifacts (SECURITY §4.10: installers are shared with a published
 * checksum). Node only, no dependencies. The file uses the `shasum -a 256` format, so a user can also
 * check it without Node:
 *
 *   cd release && shasum -a 256 -c SHA256SUMS
 *
 *   node scripts/release/checksums.mjs [dir]            writes <dir>/SHA256SUMS (default dir: release)
 *   node scripts/release/checksums.mjs --verify [dir]   exit 1 unless every artifact matches and is listed
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const SUMS_FILE = 'SHA256SUMS';

/** What counts as a release artifact: installers, archives, their block maps and update manifests. */
export function isArtifact(name) {
  return /\.(dmg|zip|exe|blockmap)$/i.test(name) || /^latest(-[a-z0-9]+)?\.yml$/i.test(name);
}

export function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/** The artifact names in `dir` (top level only), sorted. */
export function listArtifacts(dir) {
  return readdirSync(dir)
    .filter((n) => isArtifact(n) && statSync(path.join(dir, n)).isFile())
    .sort();
}

/** Writes `dir/SHA256SUMS` and returns its lines. Throws when there is nothing to sum. */
export function writeChecksums(dir) {
  const names = listArtifacts(dir);
  if (names.length === 0) throw new Error(`no release artifacts in ${dir}`);
  const lines = names.map((n) => `${sha256File(path.join(dir, n))}  ${n}`);
  writeFileSync(path.join(dir, SUMS_FILE), `${lines.join('\n')}\n`);
  return lines;
}

/** Parses a SHA256SUMS file into `[{ hash, name }]`; throws on any malformed line. */
export function parseChecksums(text) {
  return text
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => {
      const m = /^([0-9a-f]{64}) [ *]([^/\\]+)$/.exec(l);
      if (!m) throw new Error(`malformed ${SUMS_FILE} line: ${l}`);
      return { hash: m[1], name: m[2] };
    });
}

/**
 * Checks `dir` against its SHA256SUMS: every listed file exists and matches, and every artifact in
 * `dir` is listed. Returns `{ ok, problems, checked }`.
 */
export function verifyChecksums(dir) {
  const sumsPath = path.join(dir, SUMS_FILE);
  if (!existsSync(sumsPath)) return { ok: false, problems: [`${SUMS_FILE} is missing`], checked: [] };
  let entries;
  try {
    entries = parseChecksums(readFileSync(sumsPath, 'utf8'));
  } catch (err) {
    return { ok: false, problems: [String(err instanceof Error ? err.message : err)], checked: [] };
  }
  const problems = [];
  const checked = [];
  for (const { hash, name } of entries) {
    const file = path.join(dir, name);
    if (!existsSync(file)) {
      problems.push(`${name}: listed but missing`);
      continue;
    }
    // B4-A04: a directory (`..`, `.`) or an unreadable entry is a reported problem, never a throw.
    let actual;
    try {
      if (!statSync(file).isFile()) {
        problems.push(`${name}: not a regular file`);
        continue;
      }
      actual = sha256File(file);
    } catch (err) {
      problems.push(`${name}: could not be read (${err instanceof Error && 'code' in err ? err.code : 'error'})`);
      continue;
    }
    if (actual !== hash) problems.push(`${name}: checksum mismatch`);
    else checked.push(name);
  }
  const listed = new Set(entries.map((e) => e.name));
  for (const n of listArtifacts(dir)) if (!listed.has(n)) problems.push(`${n}: not listed in ${SUMS_FILE}`);
  if (entries.length === 0) problems.push(`${SUMS_FILE} lists no files`);
  return { ok: problems.length === 0, problems, checked };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2);
  const verify = args.includes('--verify');
  const dir = path.resolve(args.find((a) => !a.startsWith('--')) ?? 'release');
  if (verify) {
    const r = verifyChecksums(dir);
    for (const n of r.checked) console.log(`${n}: OK`);
    for (const p of r.problems) console.error(`${p}`);
    process.exit(r.ok ? 0 : 1);
  } else {
    for (const l of writeChecksums(dir)) console.log(l);
    console.log(`wrote ${path.join(dir, SUMS_FILE)}`);
  }
}
