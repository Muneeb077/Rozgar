/** Non-visual models of the application review screen (M3-2). */
import type { ContentItem, LlmTask, PreparedApplication, Profile } from '../../../../../shared/contracts';
import { buildAnswers, type AnswersModel } from './answers';
import { groupIssues, type ExplainedIssue } from './issues';
import { parseLetter, type LetterModel } from './letter';
import { diffResume, type ResumeDiff } from './resume-diff';

export * from './actions';
export * from './answers';
export * from './approval';
export * from './errors';
export * from './issues';
export * from './letter';
export * from './m3-0c';
export * from './progress';
export * from './resume-diff';
export * from './text';

/** `ai.previewRequest` tasks offered on the screen ("Preview what will be sent"). */
export const PREVIEW_TASKS: readonly { task: LlmTask; label: string }[] = [
  { task: 'tailor', label: 'Resume tailoring' },
  { task: 'cover_letter', label: 'Cover letter' },
  { task: 'answer', label: 'Screening answers' },
];

export interface ReviewModel {
  diff: ResumeDiff;
  letter: LetterModel;
  answers: AnswersModel;
  /** AI sentences removed from the cover letter or the answers. */
  droppedSentences: ExplainedIssue[];
  missingSkills: string[];
  /** A resume PDF that passed the ATS check (the one Rozgar uploads). */
  resumePdf: boolean;
  /** B3-09: a resume PDF that failed the ATS check; it can be opened for viewing, never uploaded. */
  failedResumePdf: boolean;
  letterPdf: boolean;
}

export function buildReview(p: PreparedApplication, pool: readonly ContentItem[], profile: Profile | null): ReviewModel {
  return {
    diff: diffResume(pool, p.resume, p.groundingIssues),
    letter: parseLetter(p.coverLetter, { pool, motivation: profile?.letterMotivation ?? null, citations: p.letterSentences }),
    answers: buildAnswers(p.answers, p.questions, profile),
    droppedSentences: groupIssues(p.groundingIssues).prose,
    missingSkills: p.missingSkills,
    // Main stores the resume PDF with its own ATS report; only an explicit `passed: false` is a failure.
    resumePdf: p.artifacts.some((a) => a.kind === 'resume_pdf' && a.atsReport?.passed !== false),
    failedResumePdf: p.artifacts.some((a) => a.kind === 'resume_pdf' && a.atsReport?.passed === false),
    letterPdf: p.artifacts.some((a) => a.kind === 'cover_letter_pdf'),
  };
}
