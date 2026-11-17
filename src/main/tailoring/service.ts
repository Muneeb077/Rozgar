/**
 * Tailoring service (SYSTEM_DESIGN §3.2 steps tailor → grounding check → render + ATS → cover letter
 * + answers). Persistence, artifacts and IPC wiring are M2-5's: this service returns everything
 * `applications.prepare` / `saveDraft` need.
 */
import type { Profile } from '../../shared/contracts/application';
import type { ContentItem, ContentSection } from '../../shared/contracts/content';
import type { JobMatch, JobRecord } from '../../shared/contracts/job';
import type { AiPreviewRequestInput, LlmRequest } from '../../shared/contracts/llm';
import type { GroundingIssue, TailoredResume } from '../../shared/contracts/tailoring';
import type { StoredTemplate } from '../content/store';
import type { LlmGateway } from '../llm/gateway';
import type { Logger } from '../log/logger';
import type { ResumeService } from '../resume';
import type { ResumeTemplate } from '../resume/template';
import { buildScoreRequest } from '../scoring/prompt';
import type { ScoringService } from '../scoring/service';
import { isMotivationQuestion, structuredAnswer, type AnswerDraft } from './answers';
import { buildOnePage, type TrimmedBuild } from './build';
import { checkCitedParagraphs, type DraftCheckInput } from './draft-check';
import { verifyTailoring, type TailorDraft } from './grounding';
import { assembleLetter, letterFraming, motivationParagraph } from './letter';
import { buildAnswerRequest, buildCoverLetterRequest, buildTailorRequest } from './requests';

export class TailoringError extends Error {
  constructor(
    readonly code: 'no_template' | 'empty_pool' | 'not_found',
    message: string,
  ) {
    super(message);
    this.name = 'TailoringError';
  }
}

export interface ApplicationContext {
  job: JobRecord;
  /** Screening questions captured for this application (for the `answer` preview). */
  questions?: readonly string[];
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

export interface TailorResult {
  resume: TailoredResume;
  issues: GroundingIssue[];
  model: string;
}

export interface CoverLetterResult {
  text: string;
  /** Sentences the draft checker removed (sourceItemId null). */
  issues: GroundingIssue[];
  model: string;
}

export interface AnswersResult {
  answers: AnswerDraft[];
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
  answers(job: JobRecord, questions: readonly string[], opts?: CallOptions & { jobSkills?: readonly string[] }): Promise<AnswersResult>;
  /** The whole prepare pipeline for one job. */
  prepare(job: JobRecord, opts?: CallOptions & { questions?: readonly string[] }): Promise<PrepareResult>;
  /** `ai.previewRequest`: the request a task would send for an application. */
  buildRequest(input: AiPreviewRequestInput): Promise<LlmRequest<unknown>>;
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
    return verifyTailoring(draft, pool, { sectionOrder: sectionOrder(template), ...(jobSkills ? { extraTerms: jobSkills } : {}), ...(companyName ? { companyName } : {}) });
  }

  async function coverLetter(job: JobRecord, opts: CallOptions & { jobSkills?: readonly string[] } = {}): Promise<CoverLetterResult> {
    const { pool } = load();
    const res = await deps.gateway.complete(buildCoverLetterRequest(job, pool, opts.signal));
    // Round 4: the AI writes the body only; code writes the framing (letter.ts).
    // Round 5: cited body sentences only, each verified against its cited pool source.
    const checked = checkCitedParagraphs(res.data.paragraphs, { ...draftInput(job, pool, opts.jobSkills), kind: 'letter' });
    const profile = await deps.getProfile();
    const name =
      [profile.contact.firstName, profile.contact.lastName].filter(Boolean).join(' ') ||
      (pool.find((i) => i.section === 'contact' && i.parentId === null)?.text ?? '').replace(/\*\*/g, '');
    // Motivation comes only from the user's saved Profile text, inserted by code (never AI-written).
    const text = assembleLetter(letterFraming(job, profile, name), checked.paragraphs, motivationParagraph(profile.letterMotivation));
    return { text: text.slice(0, 20_000), issues: checked.issues, model: res.model };
  }

  async function answers(job: JobRecord, questions: readonly string[], opts: CallOptions & { jobSkills?: readonly string[] } = {}): Promise<AnswersResult> {
    const profile = await deps.getProfile();
    const out: AnswerDraft[] = [];
    const open: { index: number; question: string }[] = [];
    for (const raw of questions.slice(0, 200)) {
      const question = raw.replace(/\s+/g, ' ').trim().slice(0, 2_000);
      if (question === '') continue;
      const s = structuredAnswer(question, profile);
      if (s) out.push(s);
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
      const checked = checkCitedParagraphs([{ sentences: a.sentences }], input);
      issues.push(...checked.issues);
      const body = checked.paragraphs.join(' ');
      // A "why" question starts with the user's own motivation text (code-inserted), when there is a draft at all.
      const motivation = body !== '' && isMotivationQuestion(slot.question) ? motivationParagraph(profile.letterMotivation) : null;
      out[slot.index] = { ...out[slot.index]!, answer: (motivation ? `${motivation}\n\n${body}` : body).slice(0, 10_000) };
    }
    return { answers: out, issues };
  }

  async function tailor(job: JobRecord, opts: CallOptions & { jobSkills?: readonly string[] } = {}): Promise<TailorResult> {
    const { pool, template } = load();
    const res = await deps.gateway.complete(buildTailorRequest(job, pool, opts.signal));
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
      let match: JobMatch | null = null;
      let jobSkills: string[] = [];
      if (deps.scoring) {
        const scored = await deps.scoring.scoreJob(job, opts);
        match = scored.match;
        jobSkills = [...scored.extraction.requiredSkills, ...scored.extraction.niceToHaveSkills];
      }
      const t = await tailor(job, { ...opts, jobSkills });
      const built = await buildOnePage(deps.resume, load().template, load().pool, t.resume);
      const resume: TailoredResume = { jobId: job.id, ...built.selection };
      const letter = await coverLetter(job, { ...opts, jobSkills });
      const ans = await answers(job, opts.questions ?? [], { ...opts, jobSkills });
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
          const open = (ctx.questions ?? []).filter((q) => q.trim() !== '' && structuredAnswer(q, profile) === null);
          return buildAnswerRequest(ctx.job, pool, open);
        }
      }
    },
  };
}
