/**
 * M3-0c review data (orchestrator decision 2026-11-17, now in the contracts):
 * - `PreparedApplication.letterSentences`: the kept AI letter sentences with the entry main verified
 *   each against (`citeLabel` is code-built). Cleared when the user edits the letter.
 * - `ScreeningAnswer.sentences` (only on `ai_draft`); cleared by an edit (`origin: 'user'`).
 * - `groundingIssues[i].area`: `resume` / `letter` / `answers` (legacy rows read as `resume`).
 * - `applications.prepareStatus` / `applications.cancelPrepare`.
 */
import type { ApplicationGroundingIssue, DraftSentence, GroundingIssue, GroundingIssueArea, IpcOutput } from '../../../../../shared/contracts';
import { call } from '../../../ui/ipc';

export type CitedSentence = DraftSentence;
export type IssueAreaField = GroundingIssueArea;
export type PrepareStatus = IpcOutput<'applications.prepareStatus'>;

/** An issue as the review gets it; `area` may be missing on rows stored before M3-0c. */
export type ReviewIssue = GroundingIssue & { area?: ApplicationGroundingIssue['area'] };

export function issueAreaOf(i: ReviewIssue): IssueAreaField {
  return i.area ?? 'resume';
}

export function prepareStatus(jobId: number): Promise<PrepareStatus> {
  return call('applications.prepareStatus', { jobId });
}

export function cancelPrepare(jobId: number): Promise<{ cancelled: boolean }> {
  return call('applications.cancelPrepare', { jobId });
}
