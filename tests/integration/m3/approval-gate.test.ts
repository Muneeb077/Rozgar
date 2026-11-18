/**
 * M3-0b approval gate (the grounding backstop): `applications.fill` (browser form and Gmail draft)
 * is refused in main unless the user approved the current draft revision; every prepare / saveDraft
 * is a new revision and clears the approval; opening a link (prepare-only) needs no approval. Also:
 * the gate keeps the B2-A01 / B2-A02 / B2-A03 behaviour (status monotonic, busy lock, soft cap) and
 * the cover-letter PDF artifact rules. Through the IPC router where it matters. Synthetic data only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { APPROVAL_MESSAGES, CLOSED_POSTING_WARNING, registerApplicationHandlers } from '../../../src/main/applications';
import { createApplyService } from '../../../src/main/apply';
import { BrowserUnavailableError, type BrowserHost } from '../../../src/main/apply/browser';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { type channels, type FillResult } from '../../../src/shared/contracts';
import { MINIMAL_PDF } from '../../helpers/apply-fixtures';
import { PASSED, setup, type Ctx } from '../m2/helpers';

const WORKDAY = 'https://acme.wd3.myworkdayjobs.com/en-US/careers/job/Toronto/Dev_R';
const trusted = { senderFrame: { url: 'app://rozgar/index.html' } } as unknown as IpcSenderEvent;

function wire(c: Ctx) {
  const opened: string[] = [];
  const browserOpens: string[] = [];
  const host: BrowserHost = {
    openPage: (url) => {
      browserOpens.push(url);
      return Promise.reject(new BrowserUnavailableError('no browser in this test'));
    },
    close: () => Promise.resolve(),
    channel: () => null,
  };
  const apply = createApplyService({
    loadForFill: (jobId) => c.service.loadForFill(jobId),
    markFilled: (id) => c.service.markFilled(id),
    markApplied: (id) => c.service.markApplied(id),
    onUnconfirmed: (id, reason) => c.service.onUnconfirmed(id, reason),
    openExternal: (url) => {
      opened.push(url);
      return Promise.resolve({ opened: true });
    },
    createEmailDraft: (ctx) => c.service.createEmailDraft(ctx),
    browser: host,
    artifactsDir: c.artifactsDir,
  });
  const handlers: IpcHandlers = {};
  registerApplicationHandlers(handlers, { applications: c.service, apply });
  const router = createIpcRouter({ isTrustedSender: () => true, handlers });
  /** "ok:<outcome|json>" or "FAILED:<message>" through the router (validation included). */
  const call = async (name: keyof typeof channels, input: unknown): Promise<string> => {
    const r = await router.dispatch(name, trusted, input);
    if (!r.ok) return `${r.error.code}:${r.error.message}`;
    const d = r.data as { outcome?: string; status?: string; application?: { status: string } };
    return `ok:${d.outcome ?? d.status ?? d.application?.status ?? JSON.stringify(d)}`;
  };
  const raw = (name: keyof typeof channels, input: unknown) => router.dispatch(name, trusted, input);
  return { handlers, opened, browserOpens, call, raw };
}

let c: Ctx;
let w: ReturnType<typeof wire>;
beforeEach(async () => {
  c = await setup({}, { autoApprove: false });
  w = wire(c);
});
afterEach(() => c.cleanup());

let mailSeq = 0;
const emailJob = () => {
  mailSeq++;
  return c.addJob({ applyUrl: null, url: `https://www.adzuna.ca/details/9${mailSeq}`, applyEmail: `jobs${mailSeq}@example.com`, source: 'adzuna', atsType: 'other', companyName: `Mailco ${mailSeq}` });
};

const NOT_APPROVED = `FAILED:${APPROVAL_MESSAGES.notApproved}`;

describe('revisions', () => {
  it('prepare makes revision 1, unapproved; a re-prepare makes revision 2 and clears an approval', async () => {
    const jobId = c.addJob();
    const p = await c.service.prepare(jobId);
    expect(p.application).toMatchObject({ revision: 1, approvedRevision: null });
    expect(c.service.approve(p.application.id, 1)).toMatchObject({ revision: 1, approvedRevision: 1 });
    const again = await c.service.prepare(jobId);
    expect(again.application).toMatchObject({ revision: 2, approvedRevision: null });
    expect(c.service.get(p.application.id).application).toMatchObject({ revision: 2, approvedRevision: null });
  });

  it.each([
    ['cover letter', { coverLetter: 'Dear Hiring Manager,\n\nI build dashboards and tests.\n\nSincerely,\nJordan Testperson' }],
    ['resume', 'resume'],
    ['answers', 'answers'],
    ['letter + answers in one save', 'both'],
  ] as const)('saveDraft (%s) is exactly one new revision and clears the approval', async (_name, kind) => {
    const jobId = c.addJob();
    const p = await c.service.prepare(jobId);
    c.service.approve(p.application.id, 1);
    const answerId = p.answers[0]!.id;
    const edits =
      kind === 'resume'
        ? { resume: p.resume }
        : kind === 'answers'
          ? { answers: [{ id: answerId, answer: 'Yes, I am.' }] }
          : kind === 'both'
            ? { coverLetter: 'Dear Hiring Manager,\n\nEdited.\n\nSincerely,\nJordan', answers: [{ id: answerId, answer: 'Yes.' }] }
            : kind;
    const saved = await c.service.saveDraft(p.application.id, edits);
    expect(saved.application).toMatchObject({ revision: 2, approvedRevision: null });
  });

  it('approve refuses a stale revision, an unprepared or submitted application, and an unknown id', async () => {
    const jobId = c.addJob();
    const p = await c.service.prepare(jobId);
    expect(await w.call('applications.approve', { applicationId: p.application.id, revision: 0 })).toBe(`FAILED:${APPROVAL_MESSAGES.staleRevision}`);
    expect(await w.call('applications.approve', { applicationId: p.application.id, revision: 2 })).toBe(`FAILED:${APPROVAL_MESSAGES.staleRevision}`);
    expect(await w.call('applications.approve', { applicationId: 99_999, revision: 1 })).toBe('FAILED:That application does not exist.');
    const r = await w.raw('applications.approve', { applicationId: p.application.id, revision: 1 });
    expect(r).toEqual({ ok: true, data: { ok: true, approvedRevision: 1 } });
    // Approving twice is idempotent.
    expect((await w.raw('applications.approve', { applicationId: p.application.id, revision: 1 })).ok).toBe(true);
    await c.service.markApplied(p.application.id);
    expect(await w.call('applications.approve', { applicationId: p.application.id, revision: 1 })).toBe('FAILED:This application was already submitted.');
    // A queued row (prepare never finished) cannot be approved.
    const queued = c.appRepo.ensureForJob(c.addJob(), 'ats_form');
    expect(await w.call('applications.approve', { applicationId: queued.id, revision: 0 })).toBe('FAILED:Prepare this application first.');
  });

  it('approve is refused while a prepare of the job runs', async () => {
    const jobId = c.addJob();
    const p = await c.service.prepare(jobId);
    let release!: () => void;
    c.tailoring.gate = new Promise((r) => (release = r));
    const run = c.service.prepare(jobId);
    expect(await w.call('applications.approve', { applicationId: p.application.id, revision: 1 })).toMatch(/being prepared/);
    release();
    c.tailoring.gate = null;
    await run;
  });

  it('the approve input is validated (no negative / fractional revision, no extra keys)', async () => {
    for (const bad of [{ applicationId: 1, revision: -1 }, { applicationId: 1, revision: 1.5 }, { applicationId: 1 }, { applicationId: 1, revision: 1, extra: true }]) {
      expect((await w.raw('applications.approve', bad)).ok).toBe(false);
    }
  });
});

describe('fill is gated in main (every acting channel)', () => {
  it('browser form: refused before approval (no browser opened, no slot), after approval it proceeds', async () => {
    const jobId = c.addJob();
    const p = await c.service.prepare(jobId);
    expect(await w.call('applications.fill', { jobId })).toBe(NOT_APPROVED);
    expect(w.browserOpens).toEqual([]);
    expect(c.appRepo.get(p.application.id)!.status).toBe('prepared');
    // The direct service paths refuse too (defence in depth).
    expect(() => c.service.reserveFill(jobId)).toThrow(APPROVAL_MESSAGES.notApproved);
    await expect(c.service.loadForFill(jobId)).rejects.toThrow(APPROVAL_MESSAGES.notApproved);
    c.service.approve(p.application.id, 1);
    // Past the gate: the (fake) browser is asked to open the form.
    expect(await w.call('applications.fill', { jobId })).toMatch(/neither could be started/);
    expect(w.browserOpens).toHaveLength(1);
  });

  it('Gmail draft: refused before approval and after an edit; the approved current revision creates one draft', async () => {
    const jobId = emailJob();
    const p = await c.service.prepare(jobId);
    expect(await w.call('applications.fill', { jobId })).toBe(NOT_APPROVED);
    expect(c.drafts).toHaveLength(0);
    c.service.approve(p.application.id, 1);
    await c.service.saveDraft(p.application.id, { coverLetter: 'Dear Hiring Manager,\n\nEdited after approval.\n\nSincerely,\nJordan' });
    expect(await w.call('applications.fill', { jobId })).toBe(NOT_APPROVED);
    expect(c.drafts).toHaveLength(0);
    c.service.approve(p.application.id, 2);
    expect(await w.call('applications.fill', { jobId })).toBe('ok:gmail_draft_created');
    expect(c.drafts).toHaveLength(1);
    expect(c.drafts[0]!.body).toContain('Edited after approval.');
    expect(c.appRepo.get(p.application.id)).toMatchObject({ status: 'filled', revision: 2, approvedRevision: 2 });
  });

  it('a draft edited between loading the fill context and creating the Gmail draft is refused', async () => {
    const jobId = emailJob();
    const p = await c.service.prepare(jobId);
    c.service.approve(p.application.id, 1);
    const ctx = (await c.service.loadForFill(jobId))!;
    await c.service.saveDraft(p.application.id, { coverLetter: 'Dear Hiring Manager,\n\nChanged.\n\nSincerely,\nJordan' });
    await expect(c.service.createEmailDraft(ctx)).rejects.toThrow(APPROVAL_MESSAGES.changed);
    expect(c.drafts).toHaveLength(0);
  });

  it('a re-prepare after approval refuses the next fill until the new revision is approved', async () => {
    const jobId = emailJob();
    const p = await c.service.prepare(jobId);
    c.service.approve(p.application.id, 1);
    await c.service.prepare(jobId);
    expect(await w.call('applications.fill', { jobId })).toBe(NOT_APPROVED);
    expect(await w.call('applications.approve', { applicationId: p.application.id, revision: 1 })).toBe(`FAILED:${APPROVAL_MESSAGES.staleRevision}`);
    c.service.approve(p.application.id, 2);
    expect(await w.call('applications.fill', { jobId })).toBe('ok:gmail_draft_created');
  });

  it('a filled application stays approved for a re-fill; an edit after the fill needs a new approval', async () => {
    const jobId = emailJob();
    const p = await c.service.prepare(jobId);
    c.service.approve(p.application.id, 1);
    expect(await w.call('applications.fill', { jobId })).toBe('ok:gmail_draft_created');
    expect(await w.call('applications.fill', { jobId })).toBe('ok:gmail_draft_created');
    await c.service.saveDraft(p.application.id, { answers: [{ id: p.answers[0]!.id, answer: 'Yes' }] });
    expect(await w.call('applications.fill', { jobId })).toBe(NOT_APPROVED);
  });

  it('prepare-only (open the link) needs no approval', async () => {
    const jobId = c.addJob({ url: WORKDAY, applyUrl: WORKDAY, atsType: 'workday', source: 'adzuna', boardSlug: null });
    const p = await c.service.prepare(jobId);
    expect(p.application).toMatchObject({ channel: 'prepare_only', approvedRevision: null });
    expect(await w.call('applications.fill', { jobId })).toBe('ok:prepare_only');
    expect(w.opened).toEqual([WORKDAY]);
  });

  it('the gate runs before the limits: an unapproved fill does not count, an approved one at the cap is refused by the cap', async () => {
    c.settings.discovery.dailySoftCap = 1;
    const a = emailJob();
    const b = emailJob();
    const pa = await c.service.prepare(a);
    const pb = await c.service.prepare(b);
    expect(await w.call('applications.fill', { jobId: a })).toBe(NOT_APPROVED);
    c.service.approve(pa.application.id, 1);
    expect(await w.call('applications.fill', { jobId: a })).toBe('ok:gmail_draft_created');
    c.service.approve(pb.application.id, 1);
    expect(await w.call('applications.fill', { jobId: b })).toMatch(/today’s limit of 1/);
  });

  it('saveDraft is refused while the application is being filled (the fill uses the approved version)', async () => {
    const jobId = emailJob();
    const p = await c.service.prepare(jobId);
    c.service.approve(p.application.id, 1);
    const release = c.service.reserveFill(jobId);
    await expect(c.service.saveDraft(p.application.id, { coverLetter: 'x' })).rejects.toThrow(/filling this application/);
    release();
    await expect(c.service.saveDraft(p.application.id, { coverLetter: 'Dear Hiring Manager,\n\nOk.\n\nSincerely,\nJ' })).resolves.toBeTruthy();
  });

  it('status stays monotonic: Applied is never undone by approve, and approve does not move updated order', async () => {
    const jobId = emailJob();
    const p = await c.service.prepare(jobId);
    const before = c.service.list().map((i) => i.application.id);
    c.service.approve(p.application.id, 1);
    expect(c.service.list().map((i) => i.application.id)).toEqual(before);
    await c.service.markApplied(p.application.id);
    expect(() => c.service.approve(p.application.id, 1)).toThrow('This application was already submitted.');
    expect(c.appRepo.get(p.application.id)!.status).toBe('Applied');
  });
});

describe('closed posting warning (B2-04): never blocks', () => {
  it('a fill of a closed job succeeds with the warning in the detail', async () => {
    const jobId = emailJob();
    const p = await c.service.prepare(jobId);
    c.service.approve(p.application.id, 1);
    c.t.db.sqlite.prepare("UPDATE job SET review_state = 'closed' WHERE id = ?").run(jobId);
    const r = (await w.raw('applications.fill', { jobId })) as { ok: true; data: FillResult };
    expect(r.ok).toBe(true);
    expect(r.data.outcome).toBe('gmail_draft_created');
    expect(r.data.detail!.startsWith(CLOSED_POSTING_WARNING)).toBe(true);
  });
});

describe('cover-letter PDF artifact', () => {
  async function withLetter(build: 'pass' | 'fail' | 'none' | 'throw') {
    c.cleanup();
    const calls: string[] = [];
    c = await setup(
      {
        buildLetterPdf: (letter) => {
          calls.push(letter);
          if (build === 'throw') return Promise.reject(new Error('boom'));
          if (build === 'none') return Promise.resolve(null);
          return Promise.resolve({ ok: true, pdf: new Uint8Array(MINIMAL_PDF), report: build === 'pass' ? PASSED : { ...PASSED, passed: false } });
        },
      },
      { autoApprove: false },
    );
    w = wire(c);
    return calls;
  }

  it('stored as cover_letter_pdf (with its ATS report) only when it passed; the text stays either way', async () => {
    for (const mode of ['pass', 'fail', 'none', 'throw'] as const) {
      const calls = await withLetter(mode);
      const p = await c.service.prepare(c.addJob());
      expect(calls).toHaveLength(1);
      const kinds = p.artifacts.map((a) => a.kind);
      expect(kinds).toContain('cover_letter_txt');
      if (mode === 'pass') {
        const pdf = p.artifacts.find((a) => a.kind === 'cover_letter_pdf')!;
        expect(pdf.atsReport?.passed).toBe(true);
        expect(pdf.path.endsWith('Jordan Testperson Cover Letter.pdf')).toBe(true);
      } else {
        expect(kinds).not.toContain('cover_letter_pdf');
      }
    }
  });

  it('a letter edit rebuilds the letter PDF and keeps the resume files; an empty letter removes both letter files', async () => {
    await withLetter('pass');
    const p = await c.service.prepare(c.addJob());
    const resumePdf = p.artifacts.find((a) => a.kind === 'resume_pdf')!;
    const edited = await c.service.saveDraft(p.application.id, { coverLetter: 'Dear Hiring Manager,\n\nNew text.\n\nSincerely,\nJordan' });
    expect(edited.artifacts.filter((a) => a.kind === 'cover_letter_pdf')).toHaveLength(1);
    expect(edited.artifacts.find((a) => a.kind === 'resume_pdf')!.sha256).toBe(resumePdf.sha256);
    const cleared = await c.service.saveDraft(p.application.id, { coverLetter: '' });
    expect(cleared.artifacts.map((a) => a.kind).sort()).toEqual(['resume_pdf', 'resume_tex']);
  });
});
