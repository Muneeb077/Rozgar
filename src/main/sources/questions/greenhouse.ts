/**
 * Greenhouse: the public Job Board API job endpoint with `questions=true`
 * (`GET boards-api.greenhouse.io/v1/boards/{slug}/jobs/{id}?questions=true`). Reads `questions`,
 * `location_questions`, `compliance[].questions` and `demographic_questions.questions`. Each item is
 * read on its own (`read.ts`); an item without a text label is skipped, never the whole form.
 */
import type { ScreeningQuestionKind } from '../../../shared/contracts';
import { GREENHOUSE_API } from '../greenhouse';
import type { RawQuestion } from './normalize';
import { asArray, asRecord, asString, asText, optionTexts, prop } from './read';

const KINDS: Readonly<Record<string, ScreeningQuestionKind>> = {
  input_text: 'text',
  textarea: 'textarea',
  multi_value_single_select: 'select',
  multi_value_multi_select: 'multiselect',
  input_file: 'file',
  boolean: 'boolean',
  input_number: 'number',
};
const kindOf = (t: string | null, fallback: ScreeningQuestionKind): ScreeningQuestionKind =>
  t !== null && Object.prototype.hasOwnProperty.call(KINDS, t) ? KINDS[t]! : fallback;

/** `{ slug, id }` → the API URL; both are validated by the caller (board slug, digits). */
export function greenhouseQuestionsUrl(slug: string, id: string): string {
  return `${GREENHOUSE_API}/${encodeURIComponent(slug)}/jobs/${encodeURIComponent(id)}?questions=true`;
}

function fromQuestion(item: unknown): RawQuestion | null {
  const q = asRecord(item);
  const label = asString(prop(q, 'label'));
  if (label === null) return null;
  const all = asArray(prop(q, 'fields'), 20).map(asRecord).filter((f) => f !== null);
  const fields = all.filter((f) => asText(prop(f, 'type')) !== 'input_hidden');
  if (all.length > 0 && fields.length === 0) return null; // only hidden inputs (latitude/longitude)
  const first = fields[0] ?? null;
  const options = optionTexts(prop(first, 'values'), 'label');
  const key = asText(prop(first, 'name'));
  return {
    label,
    kind: kindOf(asText(prop(first, 'type')), 'text'),
    required: prop(q, 'required') === true,
    ...(options.length > 0 ? { options } : {}),
    ...(key ? { key } : {}),
  };
}

function fromDemographic(item: unknown): RawQuestion | null {
  const q = asRecord(item);
  const label = asString(prop(q, 'label'));
  if (label === null) return null;
  const options = optionTexts(prop(q, 'answer_options'), 'label');
  return { label, kind: kindOf(asText(prop(q, 'type')), 'select'), required: prop(q, 'required') === true, ...(options.length > 0 ? { options } : {}) };
}

/** The questions of a Greenhouse job payload, in form order. */
export function parseGreenhouseQuestions(body: unknown): RawQuestion[] {
  const b = asRecord(body);
  if (!b) return [];
  const out: RawQuestion[] = [];
  const push = (r: RawQuestion | null) => {
    if (r) out.push(r);
  };
  for (const q of [...asArray(prop(b, 'questions'), 500), ...asArray(prop(b, 'location_questions'), 50)]) push(fromQuestion(q));
  for (const c of asArray(prop(b, 'compliance'), 20)) for (const q of asArray(prop(asRecord(c), 'questions'), 100)) push(fromQuestion(q));
  for (const q of asArray(prop(asRecord(prop(b, 'demographic_questions')), 'questions'), 100)) push(fromDemographic(q));
  return out;
}
