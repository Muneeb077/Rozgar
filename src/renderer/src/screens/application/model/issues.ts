/**
 * Grounding issues in plain language (SYSTEM_DESIGN §3.2, NOTES-tailoring). Each issue of
 * `PreparedApplication.groundingIssues` names its draft part (`area`, M3-0c; rows stored before that
 * read as `resume`):
 * - `resume` + `reverted_to_original`: a bullet rewrite was not used (the bullet kept your wording);
 * - `resume` + `dropped` + `unsupported_skill`: a skill the AI picked that is not in your content;
 * - other `resume` drops: an entry or bullet the AI made up or misattributed;
 * - `letter` / `answers`: an AI sentence removed from the cover letter / a screening answer.
 */
import type { GroundingIssue } from '../../../../../shared/contracts';
import { issueAreaOf, type ReviewIssue } from './m3-0c';
import { norm } from './text';

export type IssueArea = 'resume_bullet' | 'resume_skill' | 'resume_entry' | 'prose';

/** Where a removed AI sentence was. */
export type ProseWhere = 'letter' | 'answers';

export interface ExplainedIssue {
  issue: GroundingIssue;
  area: IssueArea;
  /** For `prose` issues. */
  where: ProseWhere | null;
  /** One sentence: what was wrong. */
  reason: string;
  /** One sentence: what Rozgar did about it. */
  outcome: string;
}

const clip = (s: string, n = 80): string => {
  const t = norm(s);
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** What was wrong, in words a non-engineer understands. */
export function issueReason(issue: GroundingIssue): string {
  const d = clip(issue.detail);
  switch (issue.kind) {
    case 'missing_source':
      return 'The AI gave no source from your content for this text.';
    case 'unknown_source':
      return 'The AI pointed to something that is not in your content.';
    case 'unsupported_number':
      return d ? `A number or amount (${d}) is not in the source it cited.` : 'A number or amount is not in the source it cited.';
    case 'unsupported_skill':
      return d ? `The skill "${d}" is not in your content for that entry.` : 'A skill is not in your content for that entry.';
    case 'unsupported_title':
      return d ? `A job title or credential (${d}) is not in the source it cited.` : 'A job title or credential is not in the source it cited.';
    case 'unsupported_date':
      return d ? `A date (${d}) is not in the source it cited.` : 'A date is not in the source it cited.';
    case 'unsupported_claim':
      return d ? `The wording goes beyond what the source says: ${d}.` : 'The wording goes beyond what the source says.';
  }
}

function areaOf(issue: ReviewIssue): IssueArea {
  const field = issueAreaOf(issue);
  if (field === 'letter' || field === 'answers') return 'prose';
  if (issue.resolution === 'reverted_to_original') return 'resume_bullet';
  return issue.kind === 'unsupported_skill' ? 'resume_skill' : 'resume_entry';
}

const OUTCOME: Record<IssueArea, string> = {
  resume_bullet: 'Rozgar kept your original bullet instead.',
  resume_skill: 'Rozgar left this skill off your resume.',
  resume_entry: 'Rozgar left this out of your resume.',
  prose: 'Rozgar removed this sentence.',
};

const PROSE_OUTCOME: Record<ProseWhere, string> = {
  letter: 'Rozgar removed this sentence from the cover letter.',
  answers: 'Rozgar removed this sentence from a screening answer.',
};

export function explainIssue(issue: ReviewIssue): ExplainedIssue {
  const area = areaOf(issue);
  if (area !== 'prose') return { issue, area, where: null, reason: issueReason(issue), outcome: OUTCOME[area] };
  const field = issueAreaOf(issue);
  const where: ProseWhere = field === 'answers' ? 'answers' : 'letter';
  return { issue, area, where, reason: issueReason(issue), outcome: PROSE_OUTCOME[where] };
}

export interface IssueGroups {
  /** Resume rewrites that were reverted, by source bullet id (shown on the bullet itself). */
  revertedBySource: Map<string, ExplainedIssue[]>;
  /** Reverted rewrites whose source is unknown (rare; listed in the resume issues list). */
  revertedOther: ExplainedIssue[];
  resumeSkills: ExplainedIssue[];
  resumeEntries: ExplainedIssue[];
  /** AI sentences removed from the cover letter or the screening answers (see `where`). */
  prose: ExplainedIssue[];
}

export function groupIssues(issues: readonly ReviewIssue[]): IssueGroups {
  const g: IssueGroups = { revertedBySource: new Map(), revertedOther: [], resumeSkills: [], resumeEntries: [], prose: [] };
  for (const raw of issues) {
    const e = explainIssue(raw);
    switch (e.area) {
      case 'resume_bullet':
        if (raw.sourceItemId) {
          const list = g.revertedBySource.get(raw.sourceItemId) ?? [];
          list.push(e);
          g.revertedBySource.set(raw.sourceItemId, list);
        } else {
          g.revertedOther.push(e);
        }
        break;
      case 'resume_skill':
        g.resumeSkills.push(e);
        break;
      case 'resume_entry':
        g.resumeEntries.push(e);
        break;
      case 'prose':
        g.prose.push(e);
        break;
    }
  }
  return g;
}
