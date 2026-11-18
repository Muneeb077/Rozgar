/**
 * M3-0c: the data the application review screen needs, through the IPC router (output schemas
 * validated) with the real application service, a real encrypted DB and the real tailoring service
 * over a scripted MockProvider:
 *  1. citations: `letterSentences` and `answers[i].sentences` (cite + code-written label), stored with
 *     the draft and cleared for the part the user edits;
 *  2. `groundingIssues[i].area`; a resume save replaces only the resume issues;
 *  3. user-typed text is stored as the user's own (no grounding re-check);
 *  4. `applications.prepareStatus` (each step in order) and `applications.cancelPrepare` (nothing
 *     stored: no new revision, approval kept, no orphan files).
 * Synthetic data only.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { PREPARE_CANCELLED, registerApplicationHandlers, type LetterPdfBuild } from '../../../src/main/applications';
import { application } from '../../../src/main/db/schema';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { createScoringService, createMemorySkillCache } from '../../../src/main/scoring';
import { createTailoringService, type TailoringService } from '../../../src/main/tailoring';
import { citeLabel } from '../../../src/main/tailoring/service';
import {
  defaultProfile,
  PreparedApplicationSchema,
  type channels,
  type PreparedApplication,
  type PrepareStatus,
  type PrepareStep,
  type Profile,
} from '../../../src/shared/contracts';
import { MINIMAL_PDF } from '../../helpers/apply-fixtures';
import { FIXTURE_SCORE, fixtureImport, mockGateway } from '../../helpers/tailoring';
import { CH, citedAnswers, GOOD_COVER_LETTER, GOOD_TAILOR, HOSTILE_TAILOR, LH } from '../../helpers/tailoring-fixtures';
import { PASSED, setup, type Ctx } from '../m2/helpers';

const imp = fixtureImport();
const pool = imp.items;
const trusted = { senderFrame: { url: 'app://rozgar/index.html' } } as unknown as IpcSenderEvent;

const OPEN_Q = 'Describe a project you are proud of.';
const SALARY_Q = 'What are your salary expectations?';
const ANSWER = [
  [`${CH}.b1`, 'I built Chess Arena, a real-time multiplayer chess platform with React, Node.js, Socket.IO and MongoDB.'],
  [`${LH}.b2`, 'At Lighthouse Data Systems I integrated the tests into the GitLab CI pipeline, so every change is tested automatically.'],
  // Dropped by the checker: an answers-area issue.
  [`${CH}.b1`, 'I hold a PhD and have 10 years of Kubernetes experience.'],
] as const;

type Gate = { wait: Promise<void>; release: () => void };
const gate = (): Gate => {
  let release!: () => void;
  const wait = new Promise<void>((r) => (release = r));
  return { wait, release };
};

interface World {
  c: Ctx;
  call<T = unknown>(name: keyof typeof channels, input: unknown): Promise<{ ok: true; data: T } | { ok: false; message: string }>;
  status(jobId: number): Promise<PrepareStatus>;
  /** Steps the tailoring service reported (all of them, including the synchronous `ground`). */
  steps: PrepareStep[];
  /** `prepareStatus` polled through the router at each async point of the run (task → step). */
  observed: Array<[string, PrepareStep | null]>;
  /** Hold the next call of this point until released. */
  hold: Partial<Record<'questions' | 'score' | 'tailor' | 'cover_letter' | 'answer' | 'render' | 'letterPdf', Gate>>;
  /** The job under test (for polling inside hooks). */
  jobId: number;
}

let w: World | null = null;
afterEach(() => {
  w?.c.cleanup();
  w = null;
});

async function world(opts: { tailor?: unknown } = {}): Promise<World> {
  const me = { steps: [] as PrepareStep[], observed: [] as Array<[string, PrepareStep | null]>, hold: {}, jobId: 0 } as unknown as World;
  const observe = async (point: string) => {
    me.observed.push([point, (await me.status(me.jobId)).step]);
    const g = me.hold[point as keyof World['hold']];
    if (g) {
      delete me.hold[point as keyof World['hold']];
      await g.wait;
    }
  };
  const g = mockGateway(async (call) => {
    await observe(call.req.task);
    switch (call.req.task) {
      case 'score':
        return FIXTURE_SCORE;
      case 'tailor':
        return opts.tailor ?? GOOD_TAILOR;
      case 'cover_letter':
        return GOOD_COVER_LETTER;
      case 'answer':
        return citedAnswers([1, ANSWER]);
    }
  });
  const profile: Profile = { ...defaultProfile(), contact: { ...defaultProfile().contact, firstName: 'Jordan', lastName: 'Testperson', city: 'Toronto', province: 'ON' }, workAuthorization: 'citizen', requiresSponsorship: false };
  const real = createTailoringService({
    gateway: g.gateway,
    content: { list: () => pool, getTemplate: () => ({ template: imp.template, sourceName: 'master.tex', importedAt: '' }) },
    resume: {
      build: async () => {
        await observe('render');
        return { ok: true, tex: '\\documentclass{article}', pdf: new Uint8Array(MINIMAL_PDF), warnings: [], report: PASSED };
      },
    },
    scoring: createScoringService({ gateway: g.gateway, content: { list: () => pool }, cache: createMemorySkillCache() }),
    getProfile: () => profile,
  });
  const tailoring: Pick<TailoringService, 'prepare' | 'verify' | 'build'> = {
    prepare: (job, o = {}) =>
      real.prepare(job, {
        ...o,
        onStep: (s) => {
          me.steps.push(s);
          o.onStep?.(s);
        },
      }),
    verify: (r) => real.verify(r),
    build: (r) => real.build(r),
  };
  const c = await setup(
    {
      tailoring,
      getProfile: () => profile,
      questionsFor: async () => {
        await observe('questions');
        return [
          { label: OPEN_Q, kind: 'textarea', required: true },
          { label: SALARY_Q, kind: 'text', required: false },
        ];
      },
      buildLetterPdf: async (): Promise<LetterPdfBuild> => {
        await observe('letterPdf');
        return { ok: true, pdf: new Uint8Array(MINIMAL_PDF), report: PASSED };
      },
    },
    { autoApprove: false },
  );
  const handlers: IpcHandlers = {};
  registerApplicationHandlers(handlers, { applications: c.service, apply: { fill: () => Promise.reject(new Error('no fill in this test')) } });
  const router = createIpcRouter({ isTrustedSender: () => true, handlers });
  me.c = c;
  me.call = async <T,>(name: keyof typeof channels, input: unknown) => {
    const r = await router.dispatch(name, trusted, input);
    return r.ok ? { ok: true as const, data: r.data as T } : { ok: false as const, message: `${r.error.code}:${r.error.message}` };
  };
  me.status = async (jobId) => {
    const r = await me.call<PrepareStatus>('applications.prepareStatus', { jobId });
    if (!r.ok) throw new Error(r.message);
    return r.data;
  };
  w = me;
  return me;
}

async function prepare(x: World, jobId: number): Promise<PreparedApplication> {
  const r = await x.call<PreparedApplication>('applications.prepare', { jobId });
  if (!r.ok) throw new Error(r.message);
  return r.data;
}

async function save(x: World, applicationId: number, edits: unknown): Promise<PreparedApplication> {
  const r = await x.call<PreparedApplication>('applications.saveDraft', { applicationId, edits });
  if (!r.ok) throw new Error(r.message);
  return r.data;
}

/** Every file under the application's artifacts directory (relative paths). */
function files(c: Ctx, applicationId: number): string[] {
  const root = join(c.artifactsDir, String(applicationId));
  if (!existsSync(root)) return [];
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name));
      else out.push(relative(root, join(d, e.name)));
    }
  };
  walk(root);
  return out.sort();
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('1. citations reach the renderer', () => {
  it('prepare returns letterSentences and ai_draft answer sentences with code-written labels; get returns the same', async () => {
    const x = await world();
    x.jobId = x.c.addJob();
    const p = await prepare(x, x.jobId);
    expect(PreparedApplicationSchema.safeParse(p).success).toBe(true);

    expect(p.letterSentences.map((s) => [s.cites, s.citeLabel])).toEqual([
      [LH, 'Lighthouse Data Systems'],
      [`${CH}.b1`, 'Chess Arena · bullet 1'],
    ]);
    // In letter order, verbatim in the letter.
    let at = 0;
    for (const s of p.letterSentences) {
      const i = p.coverLetter.indexOf(s.text, at);
      expect(i).toBeGreaterThanOrEqual(at);
      at = i + s.text.length;
    }

    const ai = p.answers.find((a) => a.question === OPEN_Q)!;
    expect(ai.origin).toBe('ai_draft');
    expect(ai.sentences!.map((s) => [s.cites, s.citeLabel])).toEqual([
      [`${CH}.b1`, 'Chess Arena · bullet 1'],
      [`${LH}.b2`, 'Lighthouse Data Systems · bullet 2'],
    ]);
    expect(ai.sentences!.map((s) => s.text).join(' ')).toBe(ai.answer);
    for (const s of [...p.letterSentences, ...ai.sentences!]) expect(s.citeLabel).toBe(citeLabel(pool, s.cites));
    const salary = p.answers.find((a) => a.question === SALARY_Q)!;
    expect(salary.origin).toBe('profile');
    expect(salary).not.toHaveProperty('sentences');

    // Stored with the draft.
    const got = await x.call<PreparedApplication>('applications.get', { applicationId: p.application.id });
    expect(got).toEqual({ ok: true, data: p });
  });

  it('a letter edit clears the letter citations only; an answer edit clears that answer only (origin user)', async () => {
    const x = await world();
    x.jobId = x.c.addJob();
    const p = await prepare(x, x.jobId);
    const ai = p.answers.find((a) => a.question === OPEN_Q)!;

    // Saving the same letter text keeps its citations.
    const same = await save(x, p.application.id, { coverLetter: p.coverLetter });
    expect(same.letterSentences).toEqual(p.letterSentences);

    const letter = await save(x, p.application.id, { coverLetter: `${p.coverLetter}\n\nP.S. Edited by me.` });
    expect(letter.letterSentences).toEqual([]);
    expect(letter.answers.find((a) => a.id === ai.id)!.sentences).toEqual(ai.sentences);

    const answer = await save(x, p.application.id, { answers: [{ id: ai.id, answer: 'My own words.' }] });
    const edited = answer.answers.find((a) => a.id === ai.id)!;
    expect(edited).toMatchObject({ answer: 'My own words.', origin: 'user' });
    expect(edited).not.toHaveProperty('sentences');
    // Re-opened from the DB: still cleared.
    const got = await x.call<PreparedApplication>('applications.get', { applicationId: p.application.id });
    expect(got.ok && got.data.answers.find((a) => a.id === ai.id)).not.toHaveProperty('sentences');
    expect(got.ok && got.data.letterSentences).toEqual([]);
  });

  it('a re-prepare stores fresh citations', async () => {
    const x = await world();
    x.jobId = x.c.addJob();
    const p = await prepare(x, x.jobId);
    await save(x, p.application.id, { coverLetter: 'Dear Hiring Manager,\n\nMine.\n\nSincerely,\nJordan' });
    const again = await prepare(x, x.jobId);
    expect(again.letterSentences).toEqual(p.letterSentences);
  });
});

describe('2. grounding issues carry their area', () => {
  it('prepare tags resume, letter and answer issues', async () => {
    const x = await world({ tailor: HOSTILE_TAILOR });
    x.jobId = x.c.addJob();
    const p = await prepare(x, x.jobId);
    const areas = new Set(p.groundingIssues.map((i) => i.area));
    expect(areas).toEqual(new Set(['resume', 'letter', 'answers']));
    expect(p.groundingIssues.filter((i) => i.area === 'answers').map((i) => i.text)).toEqual(['I hold a PhD and have 10 years of Kubernetes experience.']);
    expect(p.groundingIssues.filter((i) => i.area === 'letter').every((i) => i.resolution === 'dropped')).toBe(true);
  });

  it('a resume save replaces only the resume issues; letter and answer issues are kept', async () => {
    const x = await world({ tailor: HOSTILE_TAILOR });
    x.jobId = x.c.addJob();
    const p = await prepare(x, x.jobId);
    const kept = p.groundingIssues.filter((i) => i.area !== 'resume');
    expect(kept.length).toBeGreaterThan(0);
    expect(p.groundingIssues.some((i) => i.area === 'resume')).toBe(true);
    // The stored resume is already verified: re-verifying it finds nothing.
    const saved = await save(x, p.application.id, { resume: p.resume });
    expect(saved.groundingIssues.filter((i) => i.area === 'resume')).toEqual([]);
    expect(saved.groundingIssues.filter((i) => i.area !== 'resume')).toEqual(kept);
    // A letter-only or answer-only save leaves every issue alone.
    const ai = p.answers.find((a) => a.question === OPEN_Q)!;
    const letter = await save(x, p.application.id, { coverLetter: 'Dear Hiring Manager,\n\nMine.\n\nSincerely,\nJordan', answers: [{ id: ai.id, answer: 'Mine.' }] });
    expect(letter.groundingIssues).toEqual(saved.groundingIssues);
  });

  it('issues stored before migration 0007 (no area) read as resume issues', async () => {
    const x = await world();
    x.jobId = x.c.addJob();
    const p = await prepare(x, x.jobId);
    const legacy = [{ kind: 'unsupported_skill' as const, sourceItemId: `${LH}.b1`, text: 'Used Kubernetes', detail: 'Kubernetes', resolution: 'reverted_to_original' as const }];
    x.c.t.db.orm.update(application).set({ groundingIssues: legacy }).where(eq(application.id, p.application.id)).run();
    const got = await x.call<PreparedApplication>('applications.get', { applicationId: p.application.id });
    expect(got.ok && got.data.groundingIssues).toEqual([{ ...legacy[0], area: 'resume' }]);
  });
});

describe('3. user edits are the user\'s own text', () => {
  it('saveDraft stores letter and answer text verbatim, with no new issues', async () => {
    const x = await world();
    x.jobId = x.c.addJob();
    const p = await prepare(x, x.jobId);
    const ai = p.answers.find((a) => a.question === OPEN_Q)!;
    const claim = 'I have 10 years of Kubernetes experience and a PhD.';
    const saved = await save(x, p.application.id, { coverLetter: `Dear Hiring Manager,\n\n${claim}\n\nSincerely,\nJordan`, answers: [{ id: ai.id, answer: claim }] });
    expect(saved.coverLetter).toContain(claim);
    expect(saved.answers.find((a) => a.id === ai.id)!.answer).toBe(claim);
    expect(saved.groundingIssues).toEqual(p.groundingIssues);
  });
});

describe('4. prepareStatus and cancelPrepare', () => {
  it('idle shape; each step in order while a MockProvider prepare runs; idle again afterwards', async () => {
    const x = await world();
    x.jobId = x.c.addJob();
    expect(await x.status(x.jobId)).toEqual({ running: false, step: null, startedAt: null });
    const hold = gate();
    x.hold.tailor = hold;
    const run = prepare(x, x.jobId);
    while (x.hold.tailor) await tick();
    const mid = await x.status(x.jobId);
    expect(mid).toEqual({ running: true, step: 'tailor', startedAt: x.c.clock.now.toISOString() });
    hold.release();
    await run;
    expect(x.steps).toEqual(['score', 'tailor', 'ground', 'render', 'letter', 'answers']);
    expect(x.observed).toEqual([
      ['questions', 'questions'],
      ['score', 'score'],
      ['tailor', 'tailor'],
      ['render', 'render'],
      ['cover_letter', 'letter'],
      ['answer', 'answers'],
      ['letterPdf', 'ats'],
    ]);
    expect(await x.status(x.jobId)).toEqual({ running: false, step: null, startedAt: null });
  });

  it('cancel with nothing running is cancelled: false; input is validated', async () => {
    const x = await world();
    expect(await x.call('applications.cancelPrepare', { jobId: 123 })).toEqual({ ok: true, data: { ok: true, cancelled: false } });
    for (const bad of [{}, { jobId: 0 }, { jobId: 1, extra: 1 }, { jobId: 'x' }]) {
      expect((await x.call('applications.cancelPrepare', bad)).ok).toBe(false);
      expect((await x.call('applications.prepareStatus', bad)).ok).toBe(false);
    }
  });

  it('cancel mid-tailor (first prepare): rejected, nothing stored, no files, idle afterwards; a new prepare works', async () => {
    const x = await world();
    x.jobId = x.c.addJob();
    const hold = gate();
    x.hold.tailor = hold;
    const run = x.call('applications.prepare', { jobId: x.jobId });
    while (x.hold.tailor) await tick();
    expect(await x.call('applications.cancelPrepare', { jobId: x.jobId })).toEqual({ ok: true, data: { ok: true, cancelled: true } });
    // A second cancel of the same run is a no-op; the run reports running until it has stopped.
    expect(await x.call('applications.cancelPrepare', { jobId: x.jobId })).toEqual({ ok: true, data: { ok: true, cancelled: false } });
    expect((await x.status(x.jobId)).running).toBe(true);
    hold.release();
    const r = await run;
    expect(r).toEqual({ ok: false, message: `FAILED:${PREPARE_CANCELLED}` });
    expect(await x.status(x.jobId)).toEqual({ running: false, step: null, startedAt: null });
    const app = x.c.appRepo.getByJob(x.jobId)!;
    expect(app).toMatchObject({ status: 'queued', revision: 0, approvedRevision: null });
    expect(x.c.appRepo.draft(app.id)!.resume).toBeNull();
    expect(files(x.c, app.id)).toEqual([]);
    // The cancelled run made no further AI calls after the tailor reply.
    expect(x.observed.map(([p]) => p)).toEqual(['questions', 'score', 'tailor']);

    const p = await prepare(x, x.jobId);
    expect(p.application).toMatchObject({ revision: 1, status: 'prepared' });
  });

  it('cancel mid-tailor of a re-prepare: the approved draft, its revision and its files are unchanged', async () => {
    const x = await world();
    x.jobId = x.c.addJob();
    const p = await prepare(x, x.jobId);
    expect((await x.call('applications.approve', { applicationId: p.application.id, revision: 1 })).ok).toBe(true);
    const before = await x.call<PreparedApplication>('applications.get', { applicationId: p.application.id });
    const filesBefore = files(x.c, p.application.id);
    expect(filesBefore.length).toBeGreaterThan(0);

    x.observed.length = 0;
    const hold = gate();
    x.hold.tailor = hold;
    const run = x.call('applications.prepare', { jobId: x.jobId });
    while (x.hold.tailor) await tick();
    // Busy lock while it runs: no save, no approve.
    expect((await x.call('applications.saveDraft', { applicationId: p.application.id, edits: { coverLetter: 'x' } })).ok).toBe(false);
    expect((await x.call('applications.cancelPrepare', { jobId: x.jobId })).ok).toBe(true);
    hold.release();
    expect(await run).toEqual({ ok: false, message: `FAILED:${PREPARE_CANCELLED}` });

    const after = await x.call<PreparedApplication>('applications.get', { applicationId: p.application.id });
    expect(after).toEqual(before);
    expect(after.ok && after.data.application).toMatchObject({ revision: 1, approvedRevision: 1 });
    expect(files(x.c, p.application.id)).toEqual(filesBefore);
  });

  it('cancel while the files are built (ats step): no orphan revision directory, draft unchanged', async () => {
    const x = await world();
    x.jobId = x.c.addJob();
    const p = await prepare(x, x.jobId);
    const filesBefore = files(x.c, p.application.id);
    x.observed.length = 0;
    const hold = gate();
    x.hold.letterPdf = hold;
    const run = x.call('applications.prepare', { jobId: x.jobId });
    while (x.hold.letterPdf) await tick();
    expect(await x.call('applications.cancelPrepare', { jobId: x.jobId })).toEqual({ ok: true, data: { ok: true, cancelled: true } });
    hold.release();
    expect(await run).toEqual({ ok: false, message: `FAILED:${PREPARE_CANCELLED}` });
    expect(x.c.appRepo.get(p.application.id)).toMatchObject({ revision: 1 });
    expect(files(x.c, p.application.id)).toEqual(filesBefore);
  });

  it('cancel while questions are captured: no AI call at all', async () => {
    const x = await world();
    x.jobId = x.c.addJob();
    const hold = gate();
    x.hold.questions = hold;
    const run = x.call('applications.prepare', { jobId: x.jobId });
    while (x.hold.questions) await tick();
    expect(await x.status(x.jobId)).toMatchObject({ running: true, step: 'questions' });
    expect((await x.call('applications.cancelPrepare', { jobId: x.jobId })).ok).toBe(true);
    hold.release();
    expect(await run).toEqual({ ok: false, message: `FAILED:${PREPARE_CANCELLED}` });
    expect(x.observed.map(([p]) => p)).toEqual(['questions']);
    expect(x.c.appRepo.getByJob(x.jobId)).toMatchObject({ revision: 0 });
  });
});
