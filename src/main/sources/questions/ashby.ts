/**
 * Ashby: the posting's application form, read with the same read-only `ApiJobPosting` query the
 * public job page itself runs (`POST jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobPosting`; the
 * public posting API has no form fields). Only this one query is ever sent: no mutation, no
 * candidate data. Hidden entries are skipped; each entry is read on its own (`read.ts`).
 */
import type { ScreeningQuestionKind } from '../../../shared/contracts';
import type { RawQuestion } from './normalize';
import { asArray, asRecord, asString, asText, optionTexts, prop } from './read';

export const ASHBY_GRAPHQL_URL = 'https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobPosting';

const QUERY =
  'query ApiJobPosting($organizationHostedJobsPageName: String!, $jobPostingId: String!) { jobPosting(organizationHostedJobsPageName: $organizationHostedJobsPageName, jobPostingId: $jobPostingId) { id applicationForm { sections { fieldEntries { ... on FormFieldEntry { id field isRequired isHidden } } } } } }';

/** The fixed GraphQL request body for one posting. */
export function ashbyQuestionsRequest(slug: string, postingId: string): unknown {
  return { operationName: 'ApiJobPosting', variables: { organizationHostedJobsPageName: slug, jobPostingId: postingId }, query: QUERY };
}

const KINDS: Readonly<Record<string, ScreeningQuestionKind>> = {
  String: 'text',
  Email: 'text',
  Phone: 'text',
  Url: 'text',
  Location: 'text',
  Date: 'text',
  LongText: 'textarea',
  Number: 'number',
  Boolean: 'boolean',
  ValueSelect: 'select',
  MultiValueSelect: 'multiselect',
  File: 'file',
};

/** The questions of an `ApiJobPosting` response, in form order. */
export function parseAshbyQuestions(body: unknown): RawQuestion[] {
  const form = asRecord(prop(asRecord(prop(asRecord(prop(asRecord(body), 'data')), 'jobPosting')), 'applicationForm'));
  if (!form) return [];
  const out: RawQuestion[] = [];
  for (const section of asArray(prop(form, 'sections'), 50)) {
    for (const item of asArray(prop(asRecord(section), 'fieldEntries'), 200)) {
      const entry = asRecord(item);
      const field = asRecord(prop(entry, 'field'));
      const label = asString(prop(field, 'title'));
      if (label === null || prop(entry, 'isHidden') === true) continue;
      const type = asText(prop(field, 'type'));
      const kind = type !== null && Object.prototype.hasOwnProperty.call(KINDS, type) ? KINDS[type]! : 'text';
      const options = optionTexts(prop(field, 'selectableValues'), 'label');
      const key = asText(prop(field, 'path'));
      out.push({ label, kind, required: prop(entry, 'isRequired') === true, ...(options.length > 0 ? { options } : {}), ...(key ? { key } : {}) });
    }
  }
  return out;
}
