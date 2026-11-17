/**
 * Builders for the `tailor`, `cover_letter` and `answer` requests. `ai.previewRequest` and the real
 * calls use the same builders, so the preview is exactly what would be sent (after the gateway's
 * redaction).
 */
import type { ContentItem } from '../../shared/contracts/content';
import type { LlmRequest } from '../../shared/contracts/llm';
import { jobPromptText, type JobLike } from '../scoring/job-text';
import { supplementaryPoolText, trustedPoolText } from './pool-context';
import {
  ANSWER_MAX_TOKENS,
  ANSWER_SYSTEM_PROMPT,
  AnswerOutputSchema,
  COVER_LETTER_MAX_TOKENS,
  COVER_LETTER_SYSTEM_PROMPT,
  CoverLetterOutputSchema,
  TAILOR_MAX_TOKENS,
  TAILOR_SYSTEM_PROMPT,
  TailorOutputSchema,
  type AnswerOutput,
  type CoverLetterOutput,
  type TailorOutput,
} from './prompts';

const MAX_QUESTIONS = 50;
const MAX_QUESTION_CHARS = 2_000;

const withSignal = (signal?: AbortSignal) => (signal ? { signal } : {});

function poolBlocks(pool: readonly ContentItem[]): { trusted: string; supplementary: string[] } {
  const supp = supplementaryPoolText(pool);
  return { trusted: trustedPoolText(pool), supplementary: supp ? [supp] : [] };
}

export function buildTailorRequest(job: JobLike, pool: readonly ContentItem[], signal?: AbortSignal): LlmRequest<TailorOutput> {
  const { trusted, supplementary } = poolBlocks(pool);
  return {
    task: 'tailor',
    system: TAILOR_SYSTEM_PROMPT,
    trusted,
    untrusted: [jobPromptText(job), ...supplementary],
    schema: TailorOutputSchema,
    maxTokens: TAILOR_MAX_TOKENS,
    ...withSignal(signal),
  };
}

export function buildCoverLetterRequest(job: JobLike, pool: readonly ContentItem[], signal?: AbortSignal): LlmRequest<CoverLetterOutput> {
  const { trusted, supplementary } = poolBlocks(pool);
  return {
    task: 'cover_letter',
    system: COVER_LETTER_SYSTEM_PROMPT,
    trusted,
    untrusted: [jobPromptText(job), ...supplementary],
    schema: CoverLetterOutputSchema,
    maxTokens: COVER_LETTER_MAX_TOKENS,
    ...withSignal(signal),
  };
}

/** Numbered questions as one untrusted block (they come from the employer's form). */
export function questionBlock(questions: readonly string[]): string {
  return [
    'Application questions:',
    ...questions.slice(0, MAX_QUESTIONS).map((q, i) => `${i + 1}. ${q.replace(/\s+/g, ' ').trim().slice(0, MAX_QUESTION_CHARS)}`),
  ].join('\n');
}

export function buildAnswerRequest(
  job: JobLike,
  pool: readonly ContentItem[],
  questions: readonly string[],
  signal?: AbortSignal,
): LlmRequest<AnswerOutput> {
  const { trusted, supplementary } = poolBlocks(pool);
  return {
    task: 'answer',
    system: ANSWER_SYSTEM_PROMPT,
    trusted,
    untrusted: [jobPromptText(job), questionBlock(questions), ...supplementary],
    schema: AnswerOutputSchema,
    maxTokens: ANSWER_MAX_TOKENS,
    ...withSignal(signal),
  };
}
