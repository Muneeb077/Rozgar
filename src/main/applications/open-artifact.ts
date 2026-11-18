/**
 * `applications.openArtifact` (B3-A07, approved M3 round 2): open the generated resume or
 * cover-letter PDF of an application in the OS viewer (`shell.openPath`, injected), so the user can
 * check it before Rozgar uploads it.
 *
 * The renderer names only `{ applicationId, kind }`; the path comes from the DB row and is opened
 * only after the upload gate's checks (`resolveUploadArtifact`, SECURITY §4.6: real path inside the
 * artifacts directory, `.pdf`, `%PDF-` header, size cap, sha256 as generated; the resume must have
 * passed the ATS check) plus three more: the stored path itself is not a symlink, the file is not
 * hard-linked (one link only), and it sits at `<artifactsDir>/<applicationId>/<revision>/<name>`
 * of this very application. Nothing else is ever handed to `openPath`.
 */
import { lstatSync, realpathSync } from 'node:fs';
import { relative, sep } from 'node:path';
import type { Artifact } from '../../shared/contracts';
import { resolveUploadArtifact, UploadRefusedError } from '../apply/artifacts';
import { IpcHandlerError } from '../ipc/router';

export type OpenableArtifactKind = 'resume_pdf' | 'cover_letter_pdf';

const MISSING: Record<OpenableArtifactKind, string> = {
  resume_pdf: 'There is no resume PDF for this application yet. Prepare it first.',
  cover_letter_pdf: 'There is no cover-letter PDF for this application. It is made when Prepare has a master resume and a TeX engine.',
};

const LABEL: Record<OpenableArtifactKind, string> = { resume_pdf: 'resume PDF', cover_letter_pdf: 'cover-letter PDF' };

/**
 * Resolves the PDF to open, or throws a user-facing {@link IpcHandlerError}. Exported for tests.
 */
export function resolveOpenableArtifact(artifacts: readonly Artifact[], applicationId: number, kind: OpenableArtifactKind, artifactsDir: string): string {
  const own = artifacts.filter((a) => a.kind === kind && a.applicationId === applicationId).at(-1);
  if (!own) throw new IpcHandlerError(MISSING[kind]);
  if (kind === 'resume_pdf' && own.atsReport?.passed !== true) {
    throw new IpcHandlerError('The resume PDF did not pass the ATS check, so Rozgar does not open or upload it. Re-run Prepare.');
  }
  let st;
  try {
    st = lstatSync(own.path);
  } catch {
    throw new IpcHandlerError(`The ${LABEL[kind]} is missing. Re-run Prepare.`);
  }
  if (st.isSymbolicLink()) throw new IpcHandlerError(`The ${LABEL[kind]} is a link, not the generated file. Re-run Prepare.`);
  let real: string | null;
  try {
    real = resolveUploadArtifact([own], applicationId, kind, artifactsDir);
  } catch (e) {
    if (e instanceof UploadRefusedError) throw new IpcHandlerError(e.message);
    throw e;
  }
  if (!real) throw new IpcHandlerError(MISSING[kind]);
  // Layout: <artifactsDir>/<applicationId>/<revision>/<file>, with no symlinked directory on the way.
  const parts = relative(realpathSync(artifactsDir), real).split(sep);
  if (parts.length !== 3 || parts[0] !== String(applicationId)) {
    throw new IpcHandlerError('The generated file is not in this application’s folder. Re-run Prepare.');
  }
  const after = lstatSync(real);
  if (!after.isFile() || after.nlink !== 1) throw new IpcHandlerError(`The ${LABEL[kind]} is linked elsewhere, so Rozgar does not open it. Re-run Prepare.`);
  return real;
}

/**
 * Opens the resolved PDF with `openPath` (Electron's `shell.openPath`: resolves to '' on success,
 * else an error message).
 */
export async function openArtifactWith(
  openPath: ((path: string) => Promise<string>) | undefined,
  artifacts: readonly Artifact[],
  applicationId: number,
  kind: OpenableArtifactKind,
  artifactsDir: string,
): Promise<{ ok: true }> {
  const path = resolveOpenableArtifact(artifacts, applicationId, kind, artifactsDir);
  if (!openPath) throw new IpcHandlerError('Opening files is not available.');
  let err: string;
  try {
    err = await openPath(path);
  } catch {
    err = 'failed';
  }
  if (err !== '') throw new IpcHandlerError(`The ${LABEL[kind]} could not be opened. Is a PDF viewer installed?`);
  return { ok: true };
}
