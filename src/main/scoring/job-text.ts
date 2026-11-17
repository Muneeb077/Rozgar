/**
 * The text of a posting as it is handed to the model (always as an `untrusted[]` block, SECURITY
 * §4.5). HTML is reduced to text; the description is capped so one huge posting cannot crowd out the
 * request budget.
 */
import { createHash } from 'node:crypto';
import type { Job } from '../../shared/contracts/job';
import { htmlToText, inlineText } from '../pipeline/html';

export const MAX_JOB_DESCRIPTION_CHARS = 40_000;

export type JobLike = Pick<Job, 'title' | 'companyName' | 'location' | 'description'>;

export function jobPromptText(job: JobLike): string {
  const desc = htmlToText(job.description, MAX_JOB_DESCRIPTION_CHARS);
  return [
    `Job title: ${inlineText(job.title, 300)}`,
    `Company: ${inlineText(job.companyName, 300)}`,
    `Location: ${inlineText(job.location, 300)}`,
    '',
    'Description:',
    desc,
  ].join('\n');
}

/** sha256 of the text sent to the model: a changed posting is re-extracted. */
export function jobHash(job: JobLike): string {
  return createHash('sha256').update(jobPromptText(job)).digest('hex');
}
