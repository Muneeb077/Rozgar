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
 *
 * B3-09 (M4-1): a resume PDF that **failed** the ATS check may be opened for viewing (so the user can
 * see why it failed); the renderer labels it "Failed ATS check — not used". The same file checks
 * apply. Uploading / filling it stays refused by the upload gate (`resolveUploadArtifact`, unchanged).
 *
 * M4-1 retention: a file that is gone and older than the retention limit gets a "removed after N
 * days" message instead of "missing".
 */
import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, relative, sep } from 'node:path';
import type { Artifact } from '../../shared/contracts';
import { resolveUploadArtifact, UploadRefusedError } from '../apply/artifacts';
import { IpcHandlerError } from '../ipc/router';
import { removedAfterMessage } from '../retention';

export type OpenableArtifactKind = 'resume_pdf' | 'cover_letter_pdf';

const MISSING: Record<OpenableArtifactKind, string> = {
  resume_pdf: 'There is no resume PDF for this application yet. Prepare it first.',
  cover_letter_pdf: 'There is no cover-letter PDF for this application. It is made when Prepare has a master resume and a TeX engine.',
};

const LABEL: Record<OpenableArtifactKind, string> = { resume_pdf: 'resume PDF', cover_letter_pdf: 'cover-letter PDF' };

export interface OpenArtifactOptions {
  /** `settings.data.artifactRetentionDays`: names the limit when the file was removed by retention. */
  retentionDays?: number;
  /** When the artifact row was stored (ISO), to tell "removed after N days" from "missing". */
  createdAt?: (artifact: Artifact) => string | null;
  now?: () => Date;
}

const DAY_MS = 86_400_000;

/**
 * When a revision was written, from its folder name (`r<Date.now() base 36><8 hex>`, `writeRevision`);
 * null for any other layout.
 */
export function revisionWrittenAt(path: string): string | null {
  const rev = basename(dirname(path));
  const m = /^r([0-9a-z]{6,10})[0-9a-f]{8}$/.exec(rev);
  if (!m) return null;
  const ms = Number.parseInt(m[1]!, 36);
  return Number.isSafeInteger(ms) && ms > 0 ? new Date(ms).toISOString() : null;
}

/**
 * Resolves the PDF to open, or throws a user-facing {@link IpcHandlerError}. Exported for tests.
 */
export function resolveOpenableArtifact(
  artifacts: readonly Artifact[],
  applicationId: number,
  kind: OpenableArtifactKind,
  artifactsDir: string,
  options: OpenArtifactOptions = {},
): string {
  const own = artifacts.filter((a) => a.kind === kind && a.applicationId === applicationId).at(-1);
  if (!own) throw new IpcHandlerError(MISSING[kind]);
  let st;
  try {
    st = lstatSync(own.path);
  } catch {
    const created = (options.createdAt ?? ((a: Artifact) => revisionWrittenAt(a.path)))(own);
    const at = created === null ? Number.NaN : Date.parse(created);
    const now = (options.now ?? (() => new Date()))().getTime();
    if (options.retentionDays !== undefined && Number.isFinite(at) && now - at > options.retentionDays * DAY_MS) {
      throw new IpcHandlerError(removedAfterMessage(LABEL[kind], options.retentionDays));
    }
    throw new IpcHandlerError(`The ${LABEL[kind]} is missing. Re-run Prepare.`);
  }
  if (st.isSymbolicLink()) throw new IpcHandlerError(`The ${LABEL[kind]} is a link, not the generated file. Re-run Prepare.`);
  // B3-09: viewing a resume that failed the ATS check runs the same file checks; the upload gate
  // still refuses it for filling (it reads the stored report, not this copy).
  const checked = kind === 'resume_pdf' && own.atsReport && own.atsReport.passed !== true ? { ...own, atsReport: { ...own.atsReport, passed: true } } : own;
  if (kind === 'resume_pdf' && !own.atsReport) throw new IpcHandlerError('The resume PDF has no ATS report. Re-run Prepare.');
  let real: string | null;
  try {
    real = resolveUploadArtifact([checked], applicationId, kind, artifactsDir);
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
  options: OpenArtifactOptions = {},
): Promise<{ ok: true }> {
  const path = resolveOpenableArtifact(artifacts, applicationId, kind, artifactsDir, options);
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
