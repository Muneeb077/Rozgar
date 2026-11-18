/**
 * M3 exit check (functional + security): fresh variants of the round-1 fixes (B3-B01..B05, B3-07,
 * B3-08, B3-A07). Synthetic data only, no network, no Finder (openPath stubbed).
 * Open findings are `it.fails` with their id (docs/loop/M3/BUGS.md, "M3 exit check findings").
 */
import { copyFileSync, lstatSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FILLING_MESSAGE, registerApplicationHandlers, SAVING_MESSAGE } from '../../../src/main/applications';
import { createNoticeStore, PENDING_NOTICES_FILE } from '../../../src/main/app-notices';
import { createApplyService } from '../../../src/main/apply';
import { BrowserUnavailableError, type BrowserHost } from '../../../src/main/apply/browser';
import { artifact } from '../../../src/main/db/schema';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { reauthActionFor } from '../../../src/main/reauth/handlers';
import { checkLetterAts } from '../../../src/main/resume/ats';
import { compileTex } from '../../../src/main/resume/compiler';
import { importTex, renderLetter } from '../../../src/main/resume';
import { normalizeQuestions, parseGreenhouseQuestions } from '../../../src/main/sources/questions';
import { createTailoringService } from '../../../src/main/tailoring';
import { classifyQuestion, structuredAnswer } from '../../../src/main/tailoring/answers';
import { defaultProfile, type channels, type Profile, type ScreeningQuestion } from '../../../src/shared/contracts';
import { MINIMAL_PDF } from '../../helpers/apply-fixtures';
import { openTestDb, type TestDb } from '../../helpers/discovery-db';
import { COMPILE_TIMEOUT, readResumeFixture, texEngine } from '../../helpers/resume';
import { tempDir } from '../../helpers/security-core';
import { fixtureImport, fixtureJob, mockGateway } from '../../helpers/tailoring';
import { PASSED, setup, type Ctx } from '../../integration/m2/helpers';

const trusted = { senderFrame: { url: 'app://rozgar/index.html' } } as unknown as IpcSenderEvent;
const citizen = (over: Partial<Profile> = {}): Profile => ({ ...defaultProfile(), workAuthorization: 'citizen', requiresSponsorship: false, ...over });

function svcFor(profile: Profile) {
  const imp = fixtureImport();
  const g = mockGateway({});
  const svc = createTailoringService({
    gateway: g.gateway,
    content: { list: () => imp.items, getTemplate: () => ({ template: imp.template, sourceName: 'master.tex', importedAt: '' }) },
    resume: { build: () => Promise.reject(new Error('unused')) },
    getProfile: () => profile,
  });
  return { svc, g };
}

// ---------------------------------------------------------------------------------------------
// B3-B01 variants: confusables, combining marks, Hangul fillers, fullwidth, entity-encoded soft
// hyphen; captured via Greenhouse and sent through the service (the AI is never called).
// ---------------------------------------------------------------------------------------------
describe('exit: B3-B01 fresh variants', () => {
  const LABELS = [
    'Describe your g\u0435nder identity.', // Cyrillic e
    'Tell us about your c\u0456tizenship.', // Cyrillic i
    'Describe your gende\u0301r identity.', // combining acute
    'Describe your gen\u3164der identity.', // Hangul filler
    'Describe your gen\u115Fder identity.', // Hangul choseong filler
    'Describe your sal\u034Fary expectations.', // combining grapheme joiner
    'Describe your ＧＥＮＤＥＲ identity.', // fullwidth
    'Describe your GENDER identity.',
    'Tell us about your eth\u00ADnic background.',
    'Describe your sexual orien\u200Btation.',
    'Describe your pro\u2060nouns.',
    'Tell us about your vet\u00ADeran status.',
    'Tell us about your expected com\u200Dpensation.',
  ];

  it('captured labels are never AI drafts, and the AI is never called', async () => {
    // One capture per label (several fold to the same label and would be merged as duplicates).
    const qs = LABELS.flatMap((label) => normalizeQuestions(parseGreenhouseQuestions({ questions: [{ label, required: false, fields: [{ name: 'question_1', type: 'textarea', values: [] }] }] })));
    expect(qs).toHaveLength(LABELS.length);
    for (const q of qs) expect(classifyQuestion(q.label), JSON.stringify(q.label)).not.toBeNull();
    const { svc, g } = svcFor(citizen());
    const r = await svc.answers(fixtureJob(), qs);
    expect(g.mock.calls).toHaveLength(0);
    for (const a of r.answers) expect(a.origin, a.question).not.toBe('ai_draft');
  });

  it('a label whose soft hyphen is still entity-encoded (&shy; / &#173; / &#x00AD;) is not an AI draft', () => {
    for (const label of ['Describe your gen&shy;der identity.', 'Describe your gen&#173;der identity.', 'Describe your sal&#x00AD;ary expectations.']) {
      const [q] = normalizeQuestions(parseGreenhouseQuestions({ questions: [{ label, required: false, fields: [{ name: 'q', type: 'textarea', values: [] }] }] }));
      expect(classifyQuestion(q!.label), JSON.stringify(q!.label)).not.toBeNull();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// B3-07 variants: odd option wordings; deterministic; never the opposite fact; never AI.
// ---------------------------------------------------------------------------------------------
describe('exit: B3-07 option mapping, odd wordings', () => {
  const sel = (label: string, options: string[]): ScreeningQuestion => ({ label, kind: 'select', required: true, options });
  const ans = (q: ScreeningQuestion, p: Profile) => structuredAnswer(q.label, p, q)?.answer ?? '';

  it('long-form / upper-case / reversed / punctuated / invisible-char Yes-No options: the right fact or blank, never the opposite', () => {
    const cases: [string, string[], string, string][] = [
      ['Will you now or in the future require sponsorship for employment visa status?', ['Yes, I will require sponsorship', 'No, I will not require sponsorship'], 'No, I will not require sponsorship', 'Yes, I will require sponsorship'],
      ['Are you legally authorized to work in Canada?', ['YES', 'NO'], 'YES', 'NO'],
      ['Are you legally authorized to work in Canada?', ['No', 'Yes'], 'Yes', 'No'],
      ['Are you legally authorized to work in Canada?', ['Yes.', 'No.'], 'Yes.', 'No.'],
      ['Will you require visa sponsorship?', ['No', 'Yes'], 'No', 'Yes'],
      ['Are you legally authorized to work in Canada?', ['Ye\u00ADs', 'N\u200Bo'], 'Yes', 'No'],
    ];
    for (const [label, options, good, bad] of cases) {
      const [norm] = normalizeQuestions([{ label, kind: 'select', required: true, options }]);
      const a = ans(norm!, citizen());
      expect([good, ''], `${label} / ${JSON.stringify(options)} -> ${a}`).toContain(a);
      expect(a).not.toBe(bad);
    }
  });

  it('a user who needs sponsorship never gets "No" to a sponsorship question', () => {
    const p = citizen({ workAuthorization: 'other', requiresSponsorship: true });
    expect(['Yes', '']).toContain(ans(sel('Will you require sponsorship to work in Canada?', ['Yes', 'No']), p));
    expect(['No', '']).toContain(ans(sel('Are you eligible to work in Canada without sponsorship?', ['Yes', 'No']), p));
  });

  it('prefer-not odd wordings map to the decline option or blank; never a real self-ID value', () => {
    for (const opt of ['I don’t wish to answer', 'Decline To Self Identify', 'Prefer not to disclose.', 'I choose not to disclose']) {
      const a = ans(sel('Please identify your race / ethnicity', ['White', 'Black', 'Asian', 'Indigenous', opt]), citizen());
      expect([opt, ''], opt).toContain(a);
    }
  });

  it('the service never calls the AI for choice questions with odd options', async () => {
    const qs: ScreeningQuestion[] = [
      sel('Will you now or in the future require sponsorship?', ['Yes, I will', 'No, I won’t']),
      sel('What is your gender?', ['Male', 'Female', 'Non-binary', 'I don’t wish to answer']),
      { label: 'Are you willing to relocate?', kind: 'boolean', required: true },
      sel('Describe your preferred work arrangement.', ['Remote', 'Hybrid', 'On-site']),
    ];
    const { svc, g } = svcFor(citizen());
    const r = await svc.answers(fixtureJob(), qs);
    expect(g.mock.calls).toHaveLength(0);
    for (const a of r.answers) expect(a.origin, a.question).not.toBe('ai_draft');
  });
});

// ---------------------------------------------------------------------------------------------
// B3-08 variants.
// ---------------------------------------------------------------------------------------------
describe('exit: B3-08 accommodation vs disability, fresh wordings', () => {
  const disabled = (): Profile => ({ ...citizen(), selfId: { ...defaultProfile().selfId, disability: 'yes' } });
  it.each([
    'Do you require any accommodations to participate in the hiring process?',
    'Please let us know if you need an accommodation (AODA).',
    'Accommodation request',
    'Will you need any workplace accommodations?',
    'Do you need accom\u00ADmodation for the interview?',
  ])('"%s" never gets the disability self-ID answer and never the AI', async (label) => {
    expect(classifyQuestion(label)).not.toBe('disability');
    expect(classifyQuestion(label)).not.toBeNull();
    expect(structuredAnswer(label, disabled())?.answer).not.toBe('Yes');
    const { svc, g } = svcFor(disabled());
    await svc.answers(fixtureJob(), [{ label, kind: 'text' }]);
    expect(g.mock.calls).toHaveLength(0);
  });
  it.each(['Do you identify as having a disability?', 'Do you consider yourself a person with a disability (as defined by the AODA)?'])('"%s" stays disability', (label) => {
    expect(classifyQuestion(label)).toBe('disability');
  });
});

// ---------------------------------------------------------------------------------------------
// B3-B03 variants: pending-notices file types.
// ---------------------------------------------------------------------------------------------
const present = (f: string) => {
  try {
    lstatSync(f);
    return true;
  } catch {
    return false;
  }
};
describe('exit: B3-B03 pending-notices file types', () => {
  let t: TestDb;
  let dir: { dir: string; cleanup(): void };
  beforeEach(async () => {
    t = await openTestDb('rozgar-m3x-');
    dir = tempDir('rozgar-m3x-ud-');
  });
  afterEach(() => {
    t.cleanup();
    dir.cleanup();
  });

  it('a dangling symlink, a symlink to a directory, an empty file and a forged kind import nothing harmful and are removed', () => {
    const file = join(dir.dir, PENDING_NOTICES_FILE);
    const store = createNoticeStore({ orm: t.db.orm, userData: dir.dir });
    symlinkSync(join(dir.dir, 'nowhere.json'), file);
    expect(store.importPending()).toBe(0);
    expect(present(file)).toBe(false);
    symlinkSync(dir.dir, file);
    expect(store.importPending()).toBe(0);
    expect(present(file)).toBe(false);
    writeFileSync(file, '');
    expect(store.importPending()).toBe(0);
    expect(present(file)).toBe(false);
    writeFileSync(file, JSON.stringify({ notices: [{ id: 'x', kind: '<img src=x onerror=alert(1)>', message: 'm', at: '2026-11-17T00:00:00.000Z' }] }));
    store.importPending();
    expect(present(file)).toBe(false);
    for (const n of store.list()) expect(n.kind).not.toContain('<');
  });
});

// ---------------------------------------------------------------------------------------------
// B3-B04 variants: letter special characters survive into the PDF text.
// ---------------------------------------------------------------------------------------------
describe('exit: B3-B04 letter special characters', () => {
  const { items, template } = importTex(readResumeFixture('master.tex'));
  const LETTER = [
    'Dear Team,',
    'I am writing to apply for the Software Developer position. Over the last two years I have built and shipped web applications end to end.',
    [
      '* stars first',
      '[brackets] first',
      '] closing first',
      '{braces} first',
      '% percent first',
      '\\textbf{not bold}',
      '~ tilde ^ caret # hash & amp $ dollar _ under',
      '*[both]*',
      '**double star',
    ].join('\n'),
    'Sincerely,\nJordan',
  ].join('\n\n');

  it('no bare line break is followed by a parsable * or [, and no user control sequence survives', () => {
    const r = renderLetter(template, items, LETTER, { date: '' });
    const body = r.tex.slice(r.tex.indexOf('\\exhyphenpenalty=10000\n'));
    expect(body).not.toMatch(/\\\\\n/);
    expect(body).not.toContain('\\textbf{not bold}');
  });

  it.skipIf(!texEngine)(
    'compiled with the real engine, the letter ATS text check passes (the PDF text equals the approved text)',
    async () => {
      const r = renderLetter(template, items, LETTER, { date: '' });
      const compiled = await compileTex(r.tex, { engine: texEngine! });
      expect(compiled.ok).toBe(true);
      if (!compiled.ok) return;
      const report = await checkLetterAts(compiled.pdf, r.expectations);
      const text = report.checks.find((c) => c.name === 'letter_text');
      expect(text?.passed, text?.detail).toBe(true);
    },
    COMPILE_TIMEOUT,
  );
});

// ---------------------------------------------------------------------------------------------
// B3-B05: export is a re-auth action.
// ---------------------------------------------------------------------------------------------
describe('exit: B3-B05 export re-auth', () => {
  it('data.export and data.wipe need re-auth', () => {
    const deps = { secretConfigured: () => true } as never;
    expect(reauthActionFor('data.export', undefined, deps)).toBe('data.export');
    expect(reauthActionFor('data.wipe', undefined, deps)).toBe('data.wipe');
  });
});

// ---------------------------------------------------------------------------------------------
// B3-B02 variants: save vs fill races (fill running first; failed save releases its hold).
// ---------------------------------------------------------------------------------------------
describe('exit: B3-B02 save vs fill races', () => {
  let c: Ctx;
  let letterGate: Promise<void> | null = null;
  let letterFail = false;
  let draftGate: Promise<void> | null = null;
  let seq = 0;
  beforeEach(async () => {
    letterGate = null;
    draftGate = null;
    letterFail = false;
    c = await setup(
      {
        buildLetterPdf: async () => {
          if (letterGate) await letterGate;
          if (letterFail) throw new Error('boom');
          return null;
        },
        gmail: {
          createDraft: async (input) => {
            if (draftGate) await draftGate;
            c.drafts.push(input);
            return { id: `d-${c.drafts.length}` } as never;
          },
        },
      },
      { autoApprove: false },
    );
  });
  afterEach(() => c.cleanup());
  const wire = () => {
    const host: BrowserHost = { openPage: () => Promise.reject(new BrowserUnavailableError('no browser')), close: () => Promise.resolve(), channel: () => null };
    const apply = createApplyService({
      loadForFill: (jobId) => c.service.loadForFill(jobId),
      markFilled: (id) => c.service.markFilled(id),
      markApplied: (id) => c.service.markApplied(id),
      onUnconfirmed: (id, reason) => c.service.onUnconfirmed(id, reason),
      openExternal: () => Promise.resolve({ opened: true }),
      createEmailDraft: (ctx) => c.service.createEmailDraft(ctx),
      browser: host,
      artifactsDir: c.artifactsDir,
    });
    const handlers: IpcHandlers = {};
    registerApplicationHandlers(handlers, { applications: c.service, apply });
    const router = createIpcRouter({ isTrustedSender: () => true, handlers });
    return (name: keyof typeof channels, input: unknown) => router.dispatch(name, trusted, input);
  };
  const emailJob = () => {
    seq++;
    return c.addJob({ applyUrl: null, url: `https://www.adzuna.ca/details/9${seq}`, applyEmail: `x${seq}@example.com`, source: 'adzuna', atsType: 'other', companyName: `Racer ${seq}` });
  };

  it('a save while a fill runs is refused; the Gmail draft has the approved text; the app ends filled at the approved revision', async () => {
    const call = wire();
    const jobId = emailJob();
    const p = await c.service.prepare(jobId);
    c.service.approve(p.application.id, 1);
    let release!: () => void;
    draftGate = new Promise((r) => (release = r));
    const fill = call('applications.fill', { jobId });
    await new Promise((r) => setTimeout(r, 10));
    const saved = await c.service.saveDraft(p.application.id, { coverLetter: 'Dear Hiring Manager,\n\nSNEAKY.\n\nSincerely,\nJordan' }).then(
      () => 'saved',
      (e: Error) => e.message,
    );
    release();
    expect((await fill).ok).toBe(true);
    expect(saved).toBe(FILLING_MESSAGE);
    expect(c.appRepo.get(p.application.id)!).toMatchObject({ revision: 1, approvedRevision: 1, status: 'filled' });
    expect(JSON.stringify(c.drafts)).not.toContain('SNEAKY');
  });

  it('a save that fails releases its hold: a later approved fill is not stuck on "saving"', async () => {
    const call = wire();
    const jobId = emailJob();
    const p = await c.service.prepare(jobId);
    letterFail = true;
    await c.service.saveDraft(p.application.id, { coverLetter: 'Dear Hiring Manager,\n\nX.\n\nSincerely,\nJordan' }).catch(() => undefined);
    letterFail = false;
    c.service.approve(p.application.id, c.appRepo.get(p.application.id)!.revision);
    const r = await call('applications.fill', { jobId });
    expect(r).not.toMatchObject({ ok: false, error: { message: SAVING_MESSAGE } });
    expect(r.ok).toBe(true);
  });

  it('two overlapping saves: a fill between them is refused, and approval ends cleared', async () => {
    const call = wire();
    const jobId = emailJob();
    const p = await c.service.prepare(jobId);
    c.service.approve(p.application.id, 1);
    let release!: () => void;
    letterGate = new Promise((r) => (release = r));
    const s1 = c.service.saveDraft(p.application.id, { coverLetter: 'Dear Hiring Manager,\n\nOne.\n\nSincerely,\nJordan' }).catch((e: Error) => e.message);
    const s2 = c.service.saveDraft(p.application.id, { coverLetter: 'Dear Hiring Manager,\n\nTwo.\n\nSincerely,\nJordan' }).catch((e: Error) => e.message);
    await new Promise((r) => setTimeout(r, 10));
    expect(await call('applications.fill', { jobId })).toMatchObject({ ok: false });
    release();
    await Promise.all([s1, s2]);
    expect(c.appRepo.get(p.application.id)!.approvedRevision).toBeNull();
    expect(await call('applications.fill', { jobId })).toMatchObject({ ok: false });
    expect(c.drafts).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------
// B3-A07 variants: symlinked directories, traversal, extensions, hostile ids.
// ---------------------------------------------------------------------------------------------
describe('exit: B3-A07 openArtifact, fresh tampering', () => {
  let c: Ctx;
  let opened: string[];
  let outside: string;
  beforeEach(async () => {
    opened = [];
    c = await setup({
      openPath: (p) => {
        opened.push(p);
        return Promise.resolve('');
      },
      buildLetterPdf: () => Promise.resolve({ ok: true, pdf: new Uint8Array(MINIMAL_PDF), report: PASSED }),
    });
    outside = mkdtempSync(join(tmpdir(), 'rozgar-m3x-outside-'));
  });
  afterEach(() => {
    c.cleanup();
    rmSync(outside, { recursive: true, force: true });
  });
  const call = (input: unknown) => {
    const handlers: IpcHandlers = {};
    registerApplicationHandlers(handlers, { applications: c.service, apply: { fill: () => Promise.reject(new Error('unused')) } });
    return createIpcRouter({ isTrustedSender: () => true, handlers }).dispatch('applications.openArtifact', trusted, input);
  };
  const prepared = async () => (await c.service.prepare(c.addJob())).application.id;
  const rowOf = (id: number, kind: string) => c.t.db.orm.select().from(artifact).where(eq(artifact.applicationId, id)).all().filter((a) => a.kind === kind).at(-1)!;
  const setPath = (id: number, path: string) => c.t.db.orm.update(artifact).set({ path }).where(eq(artifact.id, id)).run();

  it('the application folder moved outside and symlinked back in place is refused', async () => {
    const id = await prepared();
    const row = rowOf(id, 'resume_pdf');
    const appDir = join(c.artifactsDir, String(id));
    expect(row.path.startsWith(appDir)).toBe(true);
    const moved = join(outside, String(id));
    renameSync(appDir, moved);
    symlinkSync(moved, appDir);
    expect(await call({ applicationId: id, kind: 'resume_pdf' })).toMatchObject({ ok: false });
    expect(opened).toEqual([]);
  });

  it("a revision folder that is a symlink into another application's folder is refused", async () => {
    const a = await prepared();
    const b = await prepared();
    const rowA = rowOf(a, 'resume_pdf');
    const rowB = rowOf(b, 'resume_pdf');
    const fake = join(c.artifactsDir, String(a), '99');
    symlinkSync(dirname(rowB.path), fake);
    setPath(rowA.id, join(fake, basename(rowB.path)));
    expect(await call({ applicationId: a, kind: 'resume_pdf' })).toMatchObject({ ok: false });
    expect(opened).toEqual([]);
  });

  it('a stored path with literal .. segments that lands in another application is refused', async () => {
    const a = await prepared();
    const b = await prepared();
    const rowA = rowOf(a, 'resume_pdf');
    const rowB = rowOf(b, 'resume_pdf');
    const rel = rowB.path.slice(c.artifactsDir.length + 1);
    setPath(rowA.id, `${c.artifactsDir}/${a}/1/../../${rel}`);
    expect(await call({ applicationId: a, kind: 'resume_pdf' })).toMatchObject({ ok: false });
    expect(opened).toEqual([]);
  });

  it('a copy named .pdf.app / "x.pdf " / .command is refused; anything opened ends in .pdf', async () => {
    const id = await prepared();
    const row = rowOf(id, 'resume_pdf');
    for (const name of ['evil.pdf.app', 'evil.pdf ', 'evil.command', 'evil.PDF']) {
      const p = join(dirname(row.path), name);
      copyFileSync(row.path, p);
      setPath(row.id, p);
      const r = await call({ applicationId: id, kind: 'resume_pdf' });
      if (!name.toLowerCase().endsWith('.pdf')) expect(r, name).toMatchObject({ ok: false });
    }
    for (const p of opened) expect(p.toLowerCase().endsWith('.pdf')).toBe(true);
  });

  it('string / negative / fractional / unsafe / null applicationId and unknown kinds are refused at the contract', async () => {
    for (const applicationId of ['1', -1, 1.5, Number.MAX_SAFE_INTEGER + 1, null]) {
      expect(await call({ applicationId, kind: 'resume_pdf' }), String(applicationId)).toMatchObject({ ok: false });
    }
    for (const kind of ['resume_tex', 'cover_letter_txt', '../resume_pdf', 'RESUME_PDF']) {
      expect(await call({ applicationId: 1, kind }), kind).toMatchObject({ ok: false });
    }
    expect(opened).toEqual([]);
  });
});
