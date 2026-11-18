/**
 * B3-A07 (approved M3 round 2): `applications.openArtifact` through the real IPC router. Only the
 * checked, generated PDF of the named application is ever handed to `openPath` (stubbed here: no
 * Finder / Preview). Hostile ids and kinds, tampered artifact rows (outside path, other
 * application's file, non-PDF, changed file), symlinks and hard links are refused, and `openPath` is
 * never called for them. Synthetic data only.
 */
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerApplicationHandlers } from '../../../src/main/applications';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { artifact } from '../../../src/main/db/schema';
import { eq } from 'drizzle-orm';
import type { channels } from '../../../src/shared/contracts';
import { MINIMAL_PDF } from '../../helpers/apply-fixtures';
import { PASSED, setup, type Ctx } from '../../integration/m2/helpers';

const trusted = { senderFrame: { url: 'app://rozgar/index.html' } } as unknown as IpcSenderEvent;

describe('applications.openArtifact (B3-A07)', () => {
  let c: Ctx;
  let opened: string[];
  let openResult: string;
  let outside: string;
  beforeEach(async () => {
    opened = [];
    openResult = '';
    c = await setup({
      openPath: (p) => {
        opened.push(p);
        return Promise.resolve(openResult);
      },
      buildLetterPdf: () => Promise.resolve({ ok: true, pdf: new Uint8Array(MINIMAL_PDF), report: PASSED }),
    });
    outside = mkdtempSync(join(tmpdir(), 'rozgar-f3-outside-'));
  });
  afterEach(() => {
    c.cleanup();
    rmSync(outside, { recursive: true, force: true });
  });

  const wire = () => {
    const handlers: IpcHandlers = {};
    registerApplicationHandlers(handlers, { applications: c.service, apply: { fill: () => Promise.reject(new Error('unused')) } });
    const router = createIpcRouter({ isTrustedSender: () => true, handlers });
    return (input: unknown) => router.dispatch('applications.openArtifact' satisfies keyof typeof channels, trusted, input);
  };
  const prepared = async () => (await c.service.prepare(c.addJob())).application.id;
  const rowOf = (applicationId: number, kind: 'resume_pdf' | 'cover_letter_pdf') =>
    c.t.db.orm.select().from(artifact).where(eq(artifact.applicationId, applicationId)).all().filter((a) => a.kind === kind).at(-1)!;
  const setPath = (id: number, path: string) => c.t.db.orm.update(artifact).set({ path }).where(eq(artifact.id, id)).run();
  const failed = (r: unknown) => {
    expect(r).toMatchObject({ ok: false });
    return (r as { error: { code: string; message: string } }).error;
  };

  it('opens the generated resume and cover-letter PDF of this application, inside the artifacts dir', async () => {
    const id = await prepared();
    const call = wire();
    expect(await call({ applicationId: id, kind: 'resume_pdf' })).toEqual({ ok: true, data: { ok: true } });
    expect(await call({ applicationId: id, kind: 'cover_letter_pdf' })).toEqual({ ok: true, data: { ok: true } });
    expect(opened).toHaveLength(2);
    const root = realpathSync(c.artifactsDir);
    expect(opened[0]).toBe(realpathSync(rowOf(id, 'resume_pdf').path));
    expect(opened[1]).toBe(realpathSync(rowOf(id, 'cover_letter_pdf').path));
    for (const p of opened) {
      expect(p.startsWith(join(root, String(id)) + '/')).toBe(true);
      expect(p.endsWith('.pdf')).toBe(true);
    }
  });

  it('refuses hostile input at the contract (no path, no other kinds, no extra keys)', async () => {
    await prepared();
    const call = wire();
    for (const bad of [
      undefined,
      {},
      { applicationId: '1', kind: 'resume_pdf' },
      { applicationId: -1, kind: 'resume_pdf' },
      { applicationId: 0, kind: 'resume_pdf' },
      { applicationId: 1.5, kind: 'resume_pdf' },
      { applicationId: 2 ** 60, kind: 'resume_pdf' },
      { applicationId: 1, kind: 'resume_tex' },
      { applicationId: 1, kind: 'cover_letter_txt' },
      { applicationId: 1, kind: '../../etc/passwd' },
      { applicationId: 1, kind: 'resume_pdf', path: '/etc/passwd' },
      JSON.parse('{"applicationId":1,"kind":"resume_pdf","__proto__":{"path":"/etc/passwd"}}'),
    ]) {
      expect(failed(await call(bad)).code, JSON.stringify(bad)).toBe('INVALID_INPUT');
    }
    expect(opened).toEqual([]);
  });

  it('an unknown application, or one with no such PDF, fails with a clear message', async () => {
    const call = wire();
    expect(failed(await call({ applicationId: 999, kind: 'resume_pdf' })).message).toBe('That application does not exist.');
    const noLetter = await setup({ openPath: (p) => (opened.push(p), Promise.resolve('')) });
    try {
      const id = (await noLetter.service.prepare(noLetter.addJob())).application.id;
      const handlers: IpcHandlers = {};
      registerApplicationHandlers(handlers, { applications: noLetter.service, apply: { fill: () => Promise.reject(new Error('unused')) } });
      const r = await createIpcRouter({ isTrustedSender: () => true, handlers }).dispatch('applications.openArtifact', trusted, { applicationId: id, kind: 'cover_letter_pdf' });
      expect(failed(r).message).toMatch(/no cover-letter PDF/i);
    } finally {
      noLetter.cleanup();
    }
    expect(opened).toEqual([]);
  });

  it('a row pointing outside the artifacts directory is refused (even a valid PDF with the right hash)', async () => {
    const id = await prepared();
    const row = rowOf(id, 'resume_pdf');
    const copy = join(outside, 'resume.pdf');
    copyFileSync(row.path, copy);
    setPath(row.id, copy);
    expect(failed(await wire()({ applicationId: id, kind: 'resume_pdf' })).message).toMatch(/outside/i);
    setPath(row.id, join(c.artifactsDir, '..', '..', 'etc-passwd.pdf'));
    expect(failed(await wire()({ applicationId: id, kind: 'resume_pdf' })).message).toMatch(/missing/i);
    expect(opened).toEqual([]);
  });

  it("another application's file (a row of A pointing into B's folder) is refused", async () => {
    const a = await prepared();
    const b = await prepared();
    const rowA = rowOf(a, 'resume_pdf');
    // Same bytes, so the sha256 matches; only the folder is wrong.
    setPath(rowA.id, rowOf(b, 'resume_pdf').path);
    expect(failed(await wire()({ applicationId: a, kind: 'resume_pdf' })).message).toMatch(/not in this application/i);
    expect(opened).toEqual([]);
  });

  it('a symlink (to a file outside, or to the real PDF) is refused', async () => {
    const id = await prepared();
    const row = rowOf(id, 'resume_pdf');
    const target = join(outside, 'secret.pdf');
    copyFileSync(row.path, target);
    const link = join(dirname(row.path), 'link.pdf');
    symlinkSync(target, link);
    setPath(row.id, link);
    expect(failed(await wire()({ applicationId: id, kind: 'resume_pdf' })).message).toMatch(/link/i);
    const inner = join(dirname(row.path), 'inner.pdf');
    symlinkSync(row.path, inner);
    setPath(row.id, inner);
    expect(failed(await wire()({ applicationId: id, kind: 'resume_pdf' })).message).toMatch(/link/i);
    // The file replaced by a symlink in place.
    const real = rowOf(id, 'cover_letter_pdf').path;
    rmSync(real);
    symlinkSync(target, real);
    expect(failed(await wire()({ applicationId: id, kind: 'cover_letter_pdf' })).message).toMatch(/link/i);
    expect(opened).toEqual([]);
  });

  it('a hard link to the generated file is refused', async () => {
    const id = await prepared();
    const row = rowOf(id, 'resume_pdf');
    linkSync(row.path, join(outside, 'hard.pdf'));
    expect(failed(await wire()({ applicationId: id, kind: 'resume_pdf' })).message).toMatch(/linked elsewhere/i);
    expect(opened).toEqual([]);
  });

  it('a non-PDF (wrong extension, wrong header, changed bytes, a directory) is refused', async () => {
    const id = await prepared();
    const row = rowOf(id, 'resume_pdf');
    const dir = dirname(row.path);
    const tex = join(dir, 'resume.tex.txt');
    copyFileSync(row.path, tex);
    setPath(row.id, tex);
    expect(failed(await wire()({ applicationId: id, kind: 'resume_pdf' })).message).toMatch(/Only PDF/);
    const fake = join(dir, 'fake.pdf');
    writeFileSync(fake, '#!/bin/sh\necho pwned\n');
    setPath(row.id, fake);
    expect(failed(await wire()({ applicationId: id, kind: 'resume_pdf' })).message).toMatch(/not a PDF/);
    setPath(row.id, row.path);
    writeFileSync(row.path, Buffer.concat([Buffer.from(MINIMAL_PDF), Buffer.from('\n% tampered')]));
    expect(failed(await wire()({ applicationId: id, kind: 'resume_pdf' })).message).toMatch(/changed/);
    const folder = join(dir, 'folder.pdf');
    mkdirSync(folder);
    setPath(row.id, folder);
    expect(failed(await wire()({ applicationId: id, kind: 'resume_pdf' })).code).toBe('FAILED');
    expect(opened).toEqual([]);
  });

  it('a resume that failed the ATS check is not opened', async () => {
    c.tailoring.atsFails = true;
    const id = await prepared();
    const r = await wire()({ applicationId: id, kind: 'resume_pdf' });
    // Either no PDF was stored or it is refused; never opened.
    expect(r).toMatchObject({ ok: false });
    expect(opened).toEqual([]);
  });

  it('an openPath failure is reported, not swallowed', async () => {
    const id = await prepared();
    openResult = 'Failed to open path';
    expect(failed(await wire()({ applicationId: id, kind: 'resume_pdf' })).message).toMatch(/could not be opened/);
  });
});
