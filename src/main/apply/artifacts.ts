/**
 * Upload gate (SECURITY §4.6): only the generated, ATS-checked PDF of **this** application is ever
 * given to a file input. The path must be a regular file inside Rozgar's artifacts directory (after
 * resolving symlinks), end in `.pdf`, start with `%PDF-`, be at most {@link MAX_UPLOAD_BYTES}, and
 * hash to the sha256 recorded when it was generated.
 */
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { extname, isAbsolute, relative, sep } from 'node:path';
import type { Artifact, ArtifactKind } from '../../shared/contracts';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export class UploadRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UploadRefusedError';
  }
}

function inside(root: string, p: string): boolean {
  const rel = relative(root, p);
  return rel !== '' && !rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel);
}

/**
 * Returns the real path of the newest artifact of `kind` for `applicationId`, after every check, or
 * null when there is none. Throws {@link UploadRefusedError} when one exists but fails a check.
 */
export function resolveUploadArtifact(
  artifacts: readonly Artifact[],
  applicationId: number,
  kind: Extract<ArtifactKind, 'resume_pdf' | 'cover_letter_pdf'>,
  artifactsDir: string,
): string | null {
  const own = artifacts.filter((a) => a.kind === kind && a.applicationId === applicationId);
  const artifact = own.at(-1);
  if (!artifact) return null;
  if (kind === 'resume_pdf' && artifact.atsReport?.passed !== true) {
    throw new UploadRefusedError('The resume has not passed the ATS check; re-run Prepare before filling.');
  }
  let root: string;
  let real: string;
  try {
    root = realpathSync(artifactsDir);
    real = realpathSync(artifact.path);
  } catch {
    throw new UploadRefusedError('The generated file is missing; re-run Prepare.');
  }
  if (!inside(root, real)) throw new UploadRefusedError('The generated file is outside Rozgar’s folder.');
  if (extname(real).toLowerCase() !== '.pdf') throw new UploadRefusedError('Only PDF files are uploaded.');
  const fd = openSync(real, 'r');
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new UploadRefusedError('The generated file is not a regular file.');
    if (st.size > MAX_UPLOAD_BYTES || st.size < 5) throw new UploadRefusedError('The generated file has an unexpected size.');
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) {
      const n = readSync(fd, buf, off, st.size - off, off);
      if (n === 0) break;
      off += n;
    }
    if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new UploadRefusedError('The generated file is not a PDF.');
    const sha = createHash('sha256').update(buf.subarray(0, off)).digest('hex');
    if (sha !== artifact.sha256) throw new UploadRefusedError('The generated file changed since it was checked; re-run Prepare.');
  } finally {
    closeSync(fd);
  }
  return real;
}
