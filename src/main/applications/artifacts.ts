/**
 * Generated files of an application (SECURITY §4.1): `<artifactsDir>/<applicationId>/<revision>/`,
 * owner-only. Every prepare / saveDraft writes a new revision directory first and only then records
 * it in the DB; afterwards older revisions are removed. A crash between the two leaves an unreferenced
 * revision behind, which the next write for that application removes — the DB never points at a
 * half-written file, and a file's sha256 always matches its row.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, rmSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import type { ArtifactKind, AtsReport } from '../../shared/contracts';
import { ensurePrivateDir, writePrivateFileAtomic } from '../paths';
import type { NewArtifact } from './repo';

export interface ArtifactFile {
  kind: ArtifactKind;
  /** File name only (no directories). */
  name: string;
  data: Uint8Array | string;
  atsReport?: AtsReport | null;
}

export const sha256Hex = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex');

/** `Jane Doe Resume.pdf` style names (ASCII, safe for uploads and Gmail attachments). */
export function displayFileName(person: string, label: string, ext: string): string {
  const clean = person
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9 ._-]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  return `${clean === '' || !/^[A-Za-z0-9]/.test(clean) ? '' : `${clean} `}${label}.${ext}`;
}

export function applicationDir(artifactsDir: string, applicationId: number): string {
  return join(artifactsDir, String(applicationId));
}

/** Writes a new revision of `files`; returns the rows to store. */
export function writeRevision(artifactsDir: string, applicationId: number, files: readonly ArtifactFile[]): NewArtifact[] {
  const rev = `r${Date.now().toString(36)}${randomBytes(4).toString('hex')}`;
  const dir = join(applicationDir(artifactsDir, applicationId), rev);
  ensurePrivateDir(artifactsDir);
  ensurePrivateDir(dirname(dir));
  ensurePrivateDir(dir);
  return files.map((f) => {
    if (f.name.includes('/') || f.name.includes('\\') || f.name.startsWith('.')) throw new Error('invalid artifact name');
    const path = join(dir, f.name);
    writePrivateFileAtomic(path, f.data);
    return { kind: f.kind, path, sha256: sha256Hex(f.data), atsReport: f.atsReport ?? null };
  });
}

/** Removes every revision directory of the application that `keep` does not reference. */
export function pruneRevisions(artifactsDir: string, applicationId: number, keep: readonly string[]): void {
  const base = applicationDir(artifactsDir, applicationId);
  const kept = new Set(
    keep
      .map((p) => relative(base, p).split(sep)[0] ?? '')
      .filter((r) => r !== '' && r !== '..'),
  );
  let entries: string[];
  try {
    entries = readdirSync(base);
  } catch {
    return;
  }
  for (const name of entries) {
    if (!kept.has(name)) rmSync(join(base, name), { recursive: true, force: true });
  }
}
