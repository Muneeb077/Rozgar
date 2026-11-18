/**
 * Tailoring service (SYSTEM_DESIGN §3.2 steps tailor → grounding check → render + ATS → cover letter
 * + answers). Persistence, artifacts and IPC wiring are M2-5's: this service returns everything
 * `applications.prepare` / `saveDraft` need.
 */
import type { PrepareStep, Profile, ScreeningQuestion } from '../../shared/contracts/application';
import type { ContentItem, ContentSection } from '../../shared/contracts/content';
import type { JobMatch, JobRecord } from '../../shared/contracts/job';
import type { AiPreviewRequestInput, LlmRequest } from '../../shared/contracts/llm';
import type { DraftSentence, GroundingIssue, TailoredResume } from '../../shared/contracts/tailoring';
import type { StoredTemplate } from '../content/store';
import type { LlmGateway } from '../llm/gateway';
import type { Logger } from '../log/logger';
import type { ResumeService } from '../resume';
import type { ResumeTemplate } from '../resume/template';
import { buildScoreRequest } from '../scoring/prompt';
import type { ScoringService } from '../scoring/service';
import { isMotivationQuestion, profileAnswer, structuredAnswer, type AnswerDraft } from './answers';
import { buildOnePage, type TrimmedBuild } from './build';
import { includePinned } from './pinned';
import { checkCitedParagraphs, type CitedParagraph, type DraftCheckInput } from './draft-check';
import { verifyTailoring, type TailorDraft } from './grounding';
import { assembleLetter, letterFraming, motivationParagraph } from './letter';
import { buildAnswerRequest, buildCoverLetterRequest, buildTailorRequest } from './requests';
import { clean, stripBold } from './text';

export class TailoringError extends Error {
  constructor(
    readonly code: 'no_template' | 'empty_pool' | 'not_found',
    message: string,
  ) {
    super(message);
    this.name = 'TailoringError';
  }
}

/**
 * A screening question: its label, or (M3-0a) the captured form question. Only a free-text question
 * (`text` / `textarea`, or a bare label) may become an AI draft; a choice, yes/no, number or file
 * question is answered from the Profile / saved answers or left for the user, and a file question
 * gets no text answer at all.
 */
export type QuestionInput = string | (Pick<ScreeningQuestion, 'label' | 'kind'> & Partial<Pick<ScreeningQuestion, 'options'>>);

/** Kinds whose answer is free text (the only ones that may reach the AI). */
const FREE_TEXT_KINDS: ReadonlySet<ScreeningQuestion['kind']> = new Set(['text', 'textarea']);

export interface ApplicationContext {
  job: JobRecord;
  /** Screening questions captured for this application (for the `answer` preview). */
  questions?: readonly QuestionInput[];
}

export interface TailoringDeps {
  gateway: Pick<LlmGateway, 'complete'>;
  content: { list(): readonly ContentItem[]; getTemplate(): StoredTemplate | null };
  resume: Pick<ResumeService, 'build'>;
  scoring?: Pick<ScoringService, 'scoreJob'>;
  getProfile: () => Profile | Promise<Profile>;
  /** For `buildRequest(applicationId, task)` (ai.previewRequest). */
  getApplicationContext?: (applicationId: number) => ApplicationContext | null | Promise<ApplicationContext | null>;
  log?: Logger;
}

export interface CallOptions {
  signal?: AbortSignal;
}

/** `prepare` progress (M3-0c): called as each step starts. Errors it throws are ignored. */
export type PrepareStepListener = (step: PrepareStep) => void;

export interface TailorResult {
  resume: TailoredResume;
  issues: GroundingIssue[];
  model: string;
}

export interface CoverLetterResult {
  text: string;
  /** M3-0c: the kept AI body sentences in order, with their cited pool id and code-written label. */
  sentences?: DraftSentence[];
  /** Sentences the draft checker removed (sourceItemId null). */
  issues: GroundingIssue[];
  model: string;
}

/** An answer draft; an `ai_draft` one also lists its kept AI sentences with their citations (M3-0c). */
export type CitedAnswerDraft = AnswerDraft & { sentences?: DraftSentence[] };

export interface AnswersResult {
  answers: CitedAnswerDraft[];
  issues: GroundingIssue[];
}

export interface PrepareResult {
  match: JobMatch | null;
  missingSkills: string[];
  resume: TailoredResume;
  /** Resume bullet issues (verifier) + issues from trimming nothing; use for `PreparedApplication.groundingIssues`. */
  groundingIssues: GroundingIssue[];
  build: TrimmedBuild;
  coverLetter: CoverLetterResult;
  answers: AnswersResult;
}

export interface TailoringService {
  tailor(job: JobRecord, opts?: CallOptions & { jobSkills?: readonly string[] }): Promise<TailorResult>;
  /** Re-runs the grounding verifier (e.g. on `saveDraft` edits). */
  verify(resume: TailoredResume, opts?: { jobSkills?: readonly string[] }): { resume: TailoredResume; issues: GroundingIssue[] };
  /** Render + compile + ATS, trimmed to one page. Use the PDF only if `result.ok && result.report.passed`. */
  build(resume: TailoredResume): Promise<TrimmedBuild & { resume: TailoredResume }>;
  coverLetter(job: JobRecord, opts?: CallOptions & { jobSkills?: readonly string[] }): Promise<CoverLetterResult>;
  answers(job: JobRecord, questions: readonly QuestionInput[], opts?: CallOptions & { jobSkills?: readonly string[] }): Promise<AnswersResult>;
  /** The whole prepare pipeline for one job. */
  prepare(job: JobRecord, opts?: CallOptions & { questions?: readonly QuestionInput[]; onStep?: PrepareStepListener }): Promise<PrepareResult>;
  /** `ai.previewRequest`: the request a task would send for an application. */
  buildRequest(input: AiPreviewRequestInput): Promise<LlmRequest<unknown>>;
}

function questionOf(q: QuestionInput): { label: string; kind: ScreeningQuestion['kind'] | null; options?: readonly string[] } {
  if (typeof q === 'string') return { label: q, kind: null };
  return { label: typeof q.label === 'string' ? q.label : '', kind: q.kind, ...(Array.isArray(q.options) ? { options: q.options } : {}) };
}

function sectionOrder(t: ResumeTemplate): ContentSection[] {
  const out: ContentSection[] = [];
  for (const s of t.sections) if (s.kind === 'content' && s.section !== 'contact' && !out.includes(s.section)) out.push(s.section);
  return out;
}

/** What the draft checker needs to know about the posting (its names are never allowed in AI text). */
function draftInput(job: JobRecord, pool: readonly ContentItem[], jobSkills?: readonly string[]): DraftCheckInput {
  return {
    pool,
    jobTitle: job.title,
    companyName: job.companyName,
    jobLocations: [job.location, job.city, job.province],
    ...(jobSkills ? { extraTerms: jobSkills } : {}),
  };
}

const SECTION_LABELS: Record<ContentItem['section'], string> = {
  contact: 'Contact',
  summary: 'Summary',
  education: 'Education',
  experience: 'Experience',
  project: 'Project',
  skills: 'Skills',
  award: 'Award',
};

const labelPart = (s: string | undefined): string => stripBold(clean(s ?? '')).replace(/\s+/g, ' ').trim();

/**
 * M3-0c: a short human label for a cited pool id, written by code from the pool entry (never from AI
 * text): the entry's org (else its title, else its section), plus ` · bullet <n>` for a bullet, where
 * `n` is the bullet's 1-based position among its entry's bullets in master-resume order. E.g.
 * `Lighthouse Data Systems · bullet 2`. Null when the id is not an entry or bullet of the pool.
 */
export function citeLabel(pool: readonly ContentItem[], id: string): string | null {
  const item = pool.find((i) => i.id === id && i.section !== 'contact');
  if (!item) return null;
  const top = item.parentId === null ? item : pool.find((i) => i.id === item.parentId && i.parentId === null);
  if (!top) return null;
  let name = labelPart(top.fields.org) || labelPart(top.fields.title) || SECTION_LABELS[top.section];
  if (name.length > 120) name = `${name.slice(0, 119).trimEnd()}…`;
  if (item === top) return name;
  const siblings = pool
    .filter((i) => i.parentId === top.id)
    .sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return `${name} · bullet ${siblings.indexOf(item) + 1}`;
}

const clip = (s: string, n = 1000) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** `checkCitedParagraphs`'s result with each kept sentence labelled for the review screen (M3-0c). */
interface CitedCheckResult {
  paragraphs: string[];
  sentences: DraftSentence[];
  issues: GroundingIssue[];
}

/**
 * Runs the single cited-paragraph checker (`checkCitedParagraphs`, B3-03) and adds the code-written
 * `citeLabel` to each kept sentence. Paragraphs and issues are the checker's own.
 */
function checkCitedLabelled(paragraphs: readonly CitedParagraph[], input: DraftCheckInput): CitedCheckResult {
  const r = checkCitedParagraphs(paragraphs, input, { sentences: true });
  const cited: DraftSentence[] = [];
  for (const s of r.sentences) {
    const label = citeLabel(input.pool, s.cites);
    // A kept sentence always cites a pool entry or bullet; the guard only keeps the contract exact.
    if (label && s.text !== '' && cited.length < 200) cited.push({ text: clip(s.text), cites: s.cites, citeLabel: label });
  }
  return { paragraphs: r.paragraphs, sentences: cited, issues: r.issues };
}

export function createTailoringService(deps: TailoringDeps): TailoringService {
  const log = deps.log?.child('tailoring');

  function load(): { pool: readonly ContentItem[]; template: ResumeTemplate } {
    const pool = deps.content.list();
    if (!pool.some((i) => i.section !== 'contact')) throw new TailoringError('empty_pool', 'The content pool is empty: import your master resume first');
    const stored = deps.content.getTemplate();
    if (!stored) throw new TailoringError('no_template', 'Import your master resume (.tex) first');
    return { pool, template: stored.template };
  }

  function verify(draft: TailorDraft, pool: readonly ContentItem[], template: ResumeTemplate, jobSkills?: readonly string[], companyName?: string) {
    const order = sectionOrder(template);
    const res = verifyTailoring(draft, pool, { sectionOrder: order, ...(jobSkills ? { extraTerms: jobSkills } : {}), ...(companyName ? { companyName } : {}) });
    // "Always include" entries are on every resume, whatever the AI chose.
    return { ...res, selection: includePinned(res.selection, pool, order) };
  }

  async function coverLetter(job: JobRecord, opts: CallOptions & { jobSkills?: readonly string[] } = {}): Promise<CoverLetterResult> {
    const { pool } = load();
    const res = await deps.gateway.complete(buildCoverLetterRequest(job, pool, opts.signal));
    // Round 4: the AI writes the body only; code writes the framing (letter.ts).
    // Round 5: cited body sentences only, each verified against its cited pool source.
    const checked = checkCitedLabelled(res.data.paragraphs, { ...draftInput(job, pool, opts.jobSkills), kind: 'letter' });
    const profile = await deps.getProfile();
    const name =
      [profile.contact.firstName, profile.contact.lastName].filter(Boolean).join(' ') ||
      (pool.find((i) => i.section === 'contact' && i.parentId === null)?.text ?? '').replace(/\*\*/g, '');
    // Motivation comes only from the user's saved Profile text, inserted by code (never AI-written).
    const text = assembleLetter(letterFraming(job, profile, name), checked.paragraphs, motivationParagraph(profile.letterMotivation));
    // An empty body gives no letter at all (`''`), so no sentences either.
    return { text: text.slice(0, 20_000), sentences: text === '' ? [] : checked.sentences, issues: checked.issues, model: res.model };
  }

  async function answers(job: JobRecord, questions: readonly QuestionInput[], opts: CallOptions & { jobSkills?: readonly string[] } = {}): Promise<AnswersResult> {
    const profile = await deps.getProfile();
    const out: CitedAnswerDraft[] = [];
    const open: { index: number; question: string }[] = [];
    for (const raw of questions.slice(0, 200)) {
      const { label, kind, options } = questionOf(raw);
      // A file question (transcript, portfolio upload) has no text answer.
      if (kind === 'file') continue;
      const question = label.replace(/\s+/g, ' ').trim().slice(0, 2_000);
      if (question === '') continue;
      // B3-07: a choice question's Profile answer is one of the form's options (or blank).
      const s = structuredAnswer(question, profile, { kind, ...(options ? { options } : {}) });
      if (s) out.push(s);
      // M3-0a: a choice / yes-no / number question never goes to the AI: the user picks.
      else if (kind !== null && !FREE_TEXT_KINDS.has(kind)) out.push({ question, answer: profileAnswer('manual', profile), origin: 'profile', needsReview: true, field: 'manual' });
      else {
        open.push({ index: out.length, question });
        out.push({ question, answer: '', origin: 'ai_draft', needsReview: true, field: null });
      }
    }
    const issues: GroundingIssue[] = [];
    if (open.length === 0) return { answers: out, issues };
    const { pool } = load();
    const batch = open.slice(0, 50);
    const res = await deps.gateway.complete(buildAnswerRequest(job, pool, batch.map((o) => o.question), opts.signal));
    const input = { ...draftInput(job, pool, opts.jobSkills), kind: 'answer' as const };
    const seen = new Set<number>();
    for (const a of res.data.answers) {
      const slot = batch[a.questionNumber - 1];
      if (!slot || seen.has(a.questionNumber)) continue;
      seen.add(a.questionNumber);
      const checked = checkCitedLabelled([{ sentences: a.sentences }], input);
      issues.push(...checked.issues);
      const body = checked.paragraphs.join(' ');
      // A "why" question starts with the user's own motivation text (code-inserted), when there is a draft at all.
      const motivation = body !== '' && isMotivationQuestion(slot.question) ? motivationParagraph(profile.letterMotivation) : null;
      // M3-0c: the AI sentences with their citations (the motivation text is the user's own, not listed).
      out[slot.index] = { ...out[slot.index]!, answer: (motivation ? `${motivation}\n\n${body}` : body).slice(0, 10_000), sentences: checked.sentences };
    }
    return { answers: out, issues };
  }

  async function tailor(job: JobRecord, opts: CallOptions & { jobSkills?: readonly string[]; onStep?: PrepareStepListener } = {}): Promise<TailorResult> {
    const { pool, template } = load();
    opts.onStep?.('tailor');
    const res = await deps.gateway.complete(buildTailorRequest(job, pool, opts.signal));
    opts.onStep?.('ground');
    const { selection, issues } = verify(res.data, pool, template, opts.jobSkills, job.companyName);
    log?.info('tailored', { jobId: job.id, issues: issues.length, bullets: selection.sections.reduce((n, s) => n + s.items.reduce((m, i) => m + i.bullets.length, 0), 0) });
    return { resume: { jobId: job.id, ...selection }, issues, model: res.model };
  }

  return {
    tailor,
    coverLetter,
    answers,

    verify(resume, opts = {}) {
      const { pool, template } = load();
      const { selection, issues } = verify(resume, pool, template, opts.jobSkills);
      return { resume: { jobId: resume.jobId, ...selection }, issues };
    },

    async build(resume) {
      const { pool, template } = load();
      const built = await buildOnePage(deps.resume, template, pool, resume);
      return { ...built, resume: { jobId: resume.jobId, ...built.selection } };
    },

    async prepare(job, opts = {}) {
      const step: PrepareStepListener = (s) => {
        // M3-0c: a cancelled prepare stops before its next step (no further render or AI call).
        opts.signal?.throwIfAborted();
        try {
          opts.onStep?.(s);
        } catch {
          // Progress is informational only.
        }
      };
      const call: CallOptions = opts.signal ? { signal: opts.signal } : {};
      let match: JobMatch | null = null;
      let jobSkills: string[] = [];
      if (deps.scoring) {
        step('score');
        const scored = await deps.scoring.scoreJob(job, call);
        match = scored.match;
        jobSkills = [...scored.extraction.requiredSkills, ...scored.extraction.niceToHaveSkills];
      }
      const t = await tailor(job, { ...call, jobSkills, onStep: step });
      step('render');
      const built = await buildOnePage(deps.resume, load().template, load().pool, t.resume);
      const resume: TailoredResume = { jobId: job.id, ...built.selection };
      step('letter');
      const letter = await coverLetter(job, { ...call, jobSkills });
      step('answers');
      const ans = await answers(job, opts.questions ?? [], { ...call, jobSkills });
      return {
        match,
        missingSkills: match?.missingSkills ?? [],
        resume,
        groundingIssues: t.issues,
        build: built,
        coverLetter: letter,
        answers: ans,
      };
    },

    async buildRequest({ applicationId, task }) {
      if (!deps.getApplicationContext) throw new TailoringError('not_found', 'AI request previews are not available');
      const ctx = await deps.getApplicationContext(applicationId);
      if (!ctx) throw new TailoringError('not_found', 'The application does not exist');
      const pool = deps.content.list();
      switch (task) {
        case 'score':
          return buildScoreRequest(ctx.job);
        case 'tailor':
          return buildTailorRequest(ctx.job, pool);
        case 'cover_letter':
          return buildCoverLetterRequest(ctx.job, pool);
        case 'answer': {
          const profile = await deps.getProfile();
          const open = (ctx.questions ?? [])
            .map(questionOf)
            .filter((q) => (q.kind === null || FREE_TEXT_KINDS.has(q.kind)) && q.label.trim() !== '' && structuredAnswer(q.label, profile) === null)
            .map((q) => q.label);
          return buildAnswerRequest(ctx.job, pool, open);
        }
      }
    },
  };
}
