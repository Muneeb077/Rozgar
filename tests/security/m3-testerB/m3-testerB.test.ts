/**
 * M3 round 1, Tester B (security). Adversarial checks of the M3 attack surface: captured screening
 * questions vs the "sensitive questions never reach the AI" rule, the approval gate under races,
 * the cover-letter PDF escaping, the app-notices pending file, `data.export` entry names, the
 * renderer's HTML sinks and the production CSP. Synthetic data only, no network.
 *
 * Open bugs are `it.fails` with their id (docs/loop/M3/BUGS.md, "Round 1 — Tester B findings (M3)").
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { APPROVAL_MESSAGES, registerApplicationHandlers, SAVING_MESSAGE } from '../../../src/main/applications';
import { createNoticeStore, PENDING_NOTICES_FILE } from '../../../src/main/app-notices';
import { createApplyService } from '../../../src/main/apply';
import { BrowserUnavailableError, type BrowserHost } from '../../../src/main/apply/browser';
import { buildExportEntries } from '../../../src/main/db/export';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from '../../../src/main/ipc/router';
import { checkLetterAts } from '../../../src/main/resume/ats';
import { compileTex } from '../../../src/main/resume/compiler';
import { importTex, renderLetter } from '../../../src/main/resume';
import { reauthActionFor } from '../../../src/main/reauth/handlers';
import { buildCsp } from '../../../src/main/security';
import { normalizeQuestions, parseGreenhouseQuestions, parseLeverQuestions } from '../../../src/main/sources/questions';
import { createTailoringService } from '../../../src/main/tailoring';
import { classifyQuestion } from '../../../src/main/tailoring/answers';
import { defaultProfile, defaultSettings, type channels, type ScreeningQuestion } from '../../../src/shared/contracts';
import { openTestDb, type TestDb } from '../../helpers/discovery-db';
import { COMPILE_TIMEOUT, readResumeFixture, texEngine } from '../../helpers/resume';
import { fixtureImport, fixtureJob, mockGateway } from '../../helpers/tailoring';
import { CH, citedAnswers } from '../../helpers/tailoring-fixtures';
import { tempDir } from '../../helpers/security-core';
import { setup, type Ctx } from '../../integration/m2/helpers';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const trusted = { senderFrame: { url: 'app://rozgar/index.html' } } as unknown as IpcSenderEvent;

// ---------------------------------------------------------------------------------------------
// 1. Captured questions: a sensitive word split by an invisible character (B3-B01)
// ---------------------------------------------------------------------------------------------

/** Sensitive questions with a soft hyphen (`&shy;`, common in HTML-authored labels) or a zero-width character inside the sensitive word. */
const SPLIT_SENSITIVE = [
  'Describe your gen\u00ADder identity.',
  'Describe your sal\u00ADary expectations.',
  'Tell us about your immi\u2060gration sta\u200Ctus.',
  'Describe your disa\uFEFFbility, if any.',
  'Describe your eth\u200Dnicity.',
  'Tell us about your citi\u200Bzenship.',
];

describe('B3-B01: captured questions with an invisible character inside a sensitive word', () => {
  it('control: the raw label (as the M2 fill-time path sees it) is classified as sensitive', () => {
    for (const l of SPLIT_SENSITIVE) expect(classifyQuestion(l), l).not.toBeNull();
  });

  it('B3-B01: after capture normalisation the label is still classified as sensitive (not an AI draft)', () => {
    const body = { questions: SPLIT_SENSITIVE.map((label, i) => ({ label, required: false, fields: [{ name: `question_${i}`, type: 'textarea', values: [] }] })) };
    const qs = normalizeQuestions(parseGreenhouseQuestions(body));
    expect(qs).toHaveLength(SPLIT_SENSITIVE.length);
    for (const q of qs) expect(classifyQuestion(q.label), q.label).not.toBeNull();
  });

  it('B3-B01: a captured Greenhouse/Lever question with a split sensitive word never reaches the AI (MockProvider calls)', async () => {
    const imp = fixtureImport();
    const gh = normalizeQuestions(
      parseGreenhouseQuestions({ questions: [{ label: 'Describe your gen\u00ADder identity.', required: true, fields: [{ name: 'question_1', type: 'textarea', values: [] }] }] }),
    );
    const tpl = JSON.stringify({ fields: [{ type: 'textarea', text: 'Tell us about your citi\u200Bzenship.', required: true }] }).replace(/"/g, '&quot;');
    const lever = normalizeQuestions(parseLeverQuestions(`<input type="hidden" name="cards[a][baseTemplate]" value="${tpl}">`));
    const captured: ScreeningQuestion[] = [...gh, ...lever];
    expect(captured).toHaveLength(2);
    const g = mockGateway({ answer: citedAnswers([1, [[`${CH}.b1`, 'I built Chess Arena, a real-time multiplayer chess platform with React, Node.js, Socket.IO and MongoDB.']]]) });
    const svc = createTailoringService({
      gateway: g.gateway,
      content: { list: () => imp.items, getTemplate: () => ({ template: imp.template, sourceName: 'master.tex', importedAt: '' }) },
      resume: { build: () => Promise.reject(new Error('unused')) },
      getProfile: () => defaultProfile(),
    });
    const r = await svc.answers(fixtureJob(), captured);
    expect(g.mock.calls).toHaveLength(0);
    for (const a of r.answers) expect(a.origin, a.question).not.toBe('ai_draft');
  });
});

// ---------------------------------------------------------------------------------------------
// 2. Approval gate races
// ---------------------------------------------------------------------------------------------

function wire(c: Ctx) {
  const host: BrowserHost = {
    openPage: () => Promise.reject(new BrowserUnavailableError('no browser in this test')),
    close: () => Promise.resolve(),
    channel: () => null,
  };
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
}

describe('approval gate races', () => {
  let c: Ctx;
  let letterGate: Promise<void> | null = null;
  let draftGate: Promise<void> | null = null;
  let seq = 0;
  beforeEach(async () => {
    letterGate = null;
    draftGate = null;
    c = await setup(
      {
        buildLetterPdf: async () => {
          if (letterGate) await letterGate;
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
  const emailJob = () => {
    seq++;
    return c.addJob({ applyUrl: null, url: `https://www.adzuna.ca/details/8${seq}`, applyEmail: `jobs${seq}@example.com`, source: 'adzuna', atsType: 'other', companyName: `Mailrace ${seq}` });
  };

  it('B3-B02: a saveDraft that started before a fill cannot land while that fill runs (no unapproved revision marked filled)', async () => {
    const call = wire(c);
    const jobId = emailJob();
    const p = await c.service.prepare(jobId);
    c.service.approve(p.application.id, 1);
    expect((await call('applications.fill', { jobId })).ok).toBe(true); // status filled, revision 1 approved (re-fill allowed)

    let releaseLetter!: () => void;
    letterGate = new Promise((r) => (releaseLetter = r));
    const save = c.service.saveDraft(p.application.id, { coverLetter: 'Dear Hiring Manager,\n\nEDITED-NEVER-APPROVED.\n\nSincerely,\nJordan' });
    await new Promise((r) => setTimeout(r, 10)); // the save is past its "being filled?" check, building the letter

    let releaseDraft!: () => void;
    draftGate = new Promise((r) => (releaseDraft = r));
    const fill = call('applications.fill', { jobId }); // re-fill of approved revision 1: reserved now
    await new Promise((r) => setTimeout(r, 10));
    releaseLetter();
    const saved = await save.then(
      () => 'saved',
      (e: Error) => e.message,
    );
    releaseDraft();
    const filled = await fill;
    // Fixed (B3-B02, triage): the save holds the application for its whole duration, so the fill
    // that starts meanwhile is refused (nothing reaches Gmail) and the save lands unapproved.
    expect(filled).toMatchObject({ ok: false, error: { message: SAVING_MESSAGE } });
    expect(saved).toBe('saved');
    expect(c.drafts).toHaveLength(1); // only the first, approved fill
    const app = c.appRepo.get(p.application.id)!;
    expect(app).toMatchObject({ revision: 2, approvedRevision: null });
    // Expected: the save is refused (the fill works on the approved version), or the application is
    // not left `filled` at a revision that was never approved nor filled.
    expect(saved === 'saved' && app.status === 'filled' && app.approvedRevision !== app.revision).toBe(false);
  });

  it('approve during a running saveDraft: the save still clears it (no approval of unseen text)', async () => {
    const jobId = emailJob();
    const p = await c.service.prepare(jobId);
    let release!: () => void;
    letterGate = new Promise((r) => (release = r));
    const save = c.service.saveDraft(p.application.id, { coverLetter: 'Dear Hiring Manager,\n\nNew.\n\nSincerely,\nJordan' });
    await new Promise((r) => setTimeout(r, 10));
    c.service.approve(p.application.id, 1);
    release();
    const saved = await save;
    expect(saved.application).toMatchObject({ revision: 2, approvedRevision: null });
    const call = wire(c);
    expect(await call('applications.fill', { jobId })).toMatchObject({ ok: false, error: { message: APPROVAL_MESSAGES.notApproved } });
    expect(c.drafts).toHaveLength(0);
  });

  it('approving one application with another application’s current revision is refused when the numbers differ, and never approves the other one', async () => {
    const a = await c.service.prepare(emailJob());
    const b = await c.service.prepare(emailJob());
    await c.service.saveDraft(b.application.id, { coverLetter: 'Dear Hiring Manager,\n\nB2.\n\nSincerely,\nJordan' });
    const call = wire(c);
    const r = await call('applications.approve', { applicationId: a.application.id, revision: 2 });
    expect(r.ok).toBe(false);
    expect(c.appRepo.get(b.application.id)!.approvedRevision).toBeNull();
    expect(c.appRepo.get(a.application.id)!.approvedRevision).toBeNull();
  });

  it('cancelPrepare mid-run leaves revision and approval exactly as before; a cancelled run never stores', async () => {
    const jobId = emailJob();
    const p = await c.service.prepare(jobId);
    c.service.approve(p.application.id, 1);
    let release!: () => void;
    c.tailoring.gate = new Promise((r) => (release = r));
    const run = c.service.prepare(jobId).catch((e: Error) => e.message);
    const call = wire(c);
    expect(await call('applications.cancelPrepare', { jobId })).toEqual({ ok: true, data: { ok: true, cancelled: true } });
    release();
    c.tailoring.gate = null;
    expect(await run).toBe('Preparing was cancelled.');
    expect(c.appRepo.get(p.application.id)).toMatchObject({ revision: 1, approvedRevision: 1 });
    // A fill during the cancelled run is refused (busy), afterwards the approved revision fills.
    expect(await call('applications.fill', { jobId })).toMatchObject({ ok: true });
    expect(c.drafts).toHaveLength(1);
  });

  it('new channels refuse hostile input (prepareStatus / cancelPrepare / approve / dismissNotice / ollamaStatus)', async () => {
    const call = wire(c);
    for (const [name, bad] of [
      ['applications.prepareStatus', { jobId: '1' }],
      ['applications.prepareStatus', { jobId: 1, extra: 1 }],
      ['applications.cancelPrepare', { jobId: -1 }],
      ['applications.cancelPrepare', { jobId: 2 ** 60 }],
      ['applications.approve', { applicationId: 1, revision: Number.NaN }],
      ['applications.approve', { applicationId: 1, revision: '1' }],
      ['applications.approve', JSON.parse('{"applicationId":1,"revision":1,"__proto__":{"x":1}}')],
    ] as const) {
      const r = await call(name, bad);
      expect(r.ok, `${name} ${JSON.stringify(bad)}`).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// 3. Cover-letter PDF: TeX injection and escaping
// ---------------------------------------------------------------------------------------------

const master = readResumeFixture('master.tex');
const { items, template } = importTex(master);
/** The letter body as rendered: between the fixed letter group and the closing. */
const bodyOf = (tex: string) => tex.slice(tex.indexOf('\\exhyphenpenalty=10000\n') + '\\exhyphenpenalty=10000\n'.length, tex.lastIndexOf('}\n' + template.closing));

describe('cover-letter TeX escaping', () => {
  const HOSTILE = [
    'Dear Team,',
    '\\input{/etc/passwd} \\immediate\\write18{touch /tmp/rozgar-pwn} ^^5cinput{x} \\catcode`\\@=11',
    '}\\end{document} \\par} \\endgroup \\csname input\\endcsname{x} $x^2$ 100% #1 & ~ _',
    '[optional] \\\\[10cm] {\\bf x} \u0000\u0007\u001b\u202Eevil\u2028next\u2029para',
    'Sincerely,\nJordan',
  ].join('\n\n');

  it('no control sequence from the letter text reaches the .tex (only the escaper’s own)', () => {
    const r = renderLetter(template, items, HOSTILE, { date: 'November 17, 2026' });
    const body = bodyOf(r.tex);
    const ESCAPER = /\\(?:textbackslash|textless|textgreater|textbar|ttfamily|char|ldots|par|textbullet|\\)(?![A-Za-z])|\\[{}$&#%]/g;
    const left = body.replace(ESCAPER, '');
    expect(left).not.toMatch(/\\/);
    for (const bad of ['\\input', '\\write18', '^^5c', '\\catcode', '\\end{document}', '\\csname', '\\endgroup']) expect(body).not.toContain(bad);
    // Braces in the body are balanced: the letter cannot close the fixed group.
    let depth = 0;
    // `\\` (the line break, B3-B04: `\\{}`) first, so its `{` is not read as an escaped brace.
    for (const ch of body.replace(/\\\\/g, '').replace(/\\[{}]/g, '')) {
      if (ch === '{') depth++;
      if (ch === '}') depth--;
      expect(depth).toBeGreaterThanOrEqual(0);
    }
    expect(depth).toBe(0);
  });

  it('B3-B04: a letter line that starts with "*" is not swallowed by the preceding \\\\ (star form)', () => {
    const r = renderLetter(template, items, 'Dear Team,\n\nWhat I bring:\n* React dashboards\n* Playwright tests\n\nSincerely,\nJordan', { date: '' });
    expect(r.tex).not.toMatch(/\\\\\n\*/);
  });

  it.skipIf(!texEngine)(
    'the hostile letter compiles in the sandbox without touching the file system outside it',
    async () => {
      const marker = '/tmp/rozgar-pwn';
      const r = renderLetter(template, items, HOSTILE, { date: 'November 17, 2026' });
      const compiled = await compileTex(r.tex, { engine: texEngine! });
      expect(existsSync(marker)).toBe(false);
      if (compiled.ok) {
        const report = await checkLetterAts(compiled.pdf, r.expectations);
        expect(report.pageCount).toBeGreaterThan(0);
        expect(Buffer.from(compiled.pdf).toString('latin1')).not.toContain('root:');
      }
    },
    COMPILE_TIMEOUT,
  );
});

// ---------------------------------------------------------------------------------------------
// 4. Pending notices file and export entry names
// ---------------------------------------------------------------------------------------------

describe('pending-notices.json', () => {
  let t: TestDb;
  let dir: { dir: string; cleanup(): void };
  beforeEach(async () => {
    t = await openTestDb('rozgar-m3b-');
    dir = tempDir('rozgar-m3b-ud-');
  });
  afterEach(() => {
    t.cleanup();
    dir.cleanup();
  });

  it('oversized, deeply nested, forged and corrupt files import nothing harmful and are removed', () => {
    const store = createNoticeStore({ orm: t.db.orm, userData: dir.dir });
    const file = join(dir.dir, PENDING_NOTICES_FILE);
    const big = { notices: [{ id: 'x', kind: 'info', message: 'a'.repeat(70_000), at: '2026-11-17T00:00:00.000Z' }] };
    const forged = { notices: [{ id: 'gmail_not_revoked', kind: 'javascript', message: '<img src=x onerror=alert(1)>', at: 'now', link: 'https://evil.example' }] };
    for (const content of [JSON.stringify(big), '['.repeat(50_000), JSON.stringify(forged), '\u0000garbage', JSON.stringify({ notices: Array.from({ length: 21 }, (_, i) => ({ id: `n${i}`, kind: 'info', message: 'm', at: '2026-11-17T00:00:00.000Z' })) })]) {
      writeFileSync(file, content);
      expect(store.importPending()).toBe(0);
      expect(existsSync(file)).toBe(false);
    }
    expect(store.list()).toEqual([]);
  });

  it(
    'B3-B03: a FIFO (or device) at pending-notices.json does not block start-up (only a small regular file is read)',
    async () => {
      const file = join(dir.dir, PENDING_NOTICES_FILE);
      execFileSync('mkfifo', [file]);
      // A writer that opens the FIFO only after 1.5 s (and then writes garbage): a blocking read waits for it.
      const writer = spawn('/bin/sh', ['-c', `sleep 1.5; printf x > "${file}"`], { stdio: 'ignore' });
      const store = createNoticeStore({ orm: t.db.orm, userData: dir.dir });
      const t0 = Date.now();
      store.importPending();
      const elapsed = Date.now() - t0;
      await new Promise((r) => writer.once('exit', r));
      expect(elapsed).toBeLessThan(500);
    },
    10_000,
  );
});

describe('data.export re-auth', () => {
  it('B3-B05: data.export (decrypted self-ID / salary / sponsorship into a plaintext zip) asks for Touch ID / password like wipe and key changes', () => {
    expect(reauthActionFor('data.export', undefined, { secretConfigured: () => true })).not.toBeNull();
  });
});

describe('data.export entry names', () => {
  it('hostile artifact file names inside the artifacts folder become flat, safe zip entries; files outside are never read', () => {
    const tmp = tempDir('rozgar-m3b-exp-');
    try {
      const artifacts = join(tmp.dir, 'artifacts');
      const appDir = join(artifacts, '1', 'r1');
      mkdirSync(appDir, { recursive: true });
      const names = ['..', '...pdf', '\u202Efdp.exe', 'CON', 'a\\..\\..\\b.pdf', 'x:y*z?.pdf', '.hidden'];
      const paths = names.map((n) => {
        const p = join(appDir, n === '..' ? 'dotdot' : n);
        writeFileSync(p, 'ARTIFACT');
        return p;
      });
      writeFileSync(join(tmp.dir, 'secret.txt'), 'OUTSIDE-CANARY');
      paths.push(join(appDir, '..', '..', '..', 'secret.txt'));
      const draft = {
        application: { id: 1, jobId: 1 },
        artifacts: paths.map((p) => ({ kind: 'resume_pdf', path: p, sha256: 'x', atsReport: null })),
        resume: null,
        groundingIssues: [],
        missingSkills: [],
        coverLetter: null,
        answers: [],
        filledAt: null,
      };
      const entries = buildExportEntries({
        appVersion: '0.1.0',
        now: new Date('2026-11-17T00:00:00Z'),
        settings: defaultSettings(),
        profile: defaultProfile(),
        content: [],
        template: null,
        applications: [{ draft: draft as never, job: null }],
        trackerFile: null,
        artifactsDir: artifacts,
      });
      // The first four entries are the JSON, README.txt, sensitive/profile.json (B4-03) and
      // sensitive/answers.json (export v3, B4-X01).
      for (const e of entries.slice(4)) {
        expect(e.name).toMatch(/^artifacts\/1\/[^/\\:*?"<>|\p{Cc}\p{Cf}]+$/u);
        expect(e.name.split('/').slice(2)[0]).not.toMatch(/^\.|^\.\.$/);
      }
      expect(entries).toHaveLength(4 + names.length);
      expect(entries.some((e) => Buffer.from(e.data).toString().includes('OUTSIDE-CANARY'))).toBe(false);
    } finally {
      tmp.cleanup();
    }
  });
});

// ---------------------------------------------------------------------------------------------
// 5. Renderer: no HTML sinks, production CSP
// ---------------------------------------------------------------------------------------------

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? sourceFiles(p) : /\.(tsx?|css|html)$/.test(n) ? [p] : [];
  });
}

describe('renderer sinks and CSP', () => {
  it('no renderer source writes HTML, builds a link/src/style from data, or reaches Node/Electron', () => {
    const files = sourceFiles(join(ROOT, 'src', 'renderer'));
    expect(files.length).toBeGreaterThan(20);
    const SINKS = [
      /dangerouslySetInnerHTML/,
      /\.innerHTML\b|\.outerHTML\b|insertAdjacentHTML|document\.write|createContextualFragment/,
      /\bhref=\{|\bsrc=\{|\bsrcDoc\b|<form\b[^>]*\baction=|\bformAction\b|<iframe|<webview|<embed|<object/,
      /javascript:/i,
      /\beval\(|new Function\(|setTimeout\(\s*['"`]/,
      /window\.open\(|location\.(?:href|assign|replace)\s*[=(]/,
      /\bipcRenderer\b|require\(|from 'electron'|from "electron"|from 'node:/,
      /@import\s+url|url\(\s*['"]?https?:/,
    ];
    for (const f of files) {
      if (/\.test\.|README/.test(f)) continue;
      const src = readFileSync(f, 'utf8');
      for (const re of SINKS) expect(re.test(src), `${f.slice(ROOT.length)} matches ${re}`).toBe(false);
      // DOMParser (an inert document: no scripts, no loads) only in the text extractor, read as text.
      if (/DOMParser/.test(src)) expect(f.endsWith(join('ui', 'text.ts')), f).toBe(true);
    }
  });

  it('production CSP: self only, no inline/eval, no remote origins', () => {
    for (const csp of [buildCsp(), buildCsp({ delivery: 'header' })]) {
      expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|wasm-unsafe|https?:|wss?:|\*|blob:/);
      expect(csp).toMatch(/script-src 'self'(;|$)/);
      expect(csp).toMatch(/object-src 'none'/);
      expect(csp).toMatch(/frame-src 'none'/);
    }
  });
});
