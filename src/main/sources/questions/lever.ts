/**
 * Lever has no public API for application forms, so the public apply page
 * (`GET jobs.lever.co/{slug}/{id}/apply`) is read as text. Its custom questions ("cards") and
 * voluntary surveys each carry their definition as JSON in a hidden
 * `cards[<id>][baseTemplate]` / `surveysResponses[<id>][baseTemplate]` input; only those inputs are
 * read (no script runs, no DOM). Lever's built-in fields (name, email, phone, location, current
 * company, links, résumé, "Additional information" = the cover letter) are the filler's and are not
 * questions here. The scan is linear (indexOf), so a hostile page cannot make it quadratic.
 */
import type { ScreeningQuestionKind } from '../../../shared/contracts';
import { decodeEntities } from '../../pipeline/html';
import type { RawQuestion } from './normalize';
import { asArray, asRecord, asString, asText, optionTexts, prop } from './read';

/** Largest page read (characters); a real apply page is well below 1 MB. */
const MAX_PAGE_CHARS = 3_000_000;
const MAX_TAG_CHARS = 300_000;
const MAX_TEMPLATES = 100;

const KINDS: Readonly<Record<string, ScreeningQuestionKind>> = {
  'multiple-choice': 'select',
  dropdown: 'select',
  'multiple-select': 'multiselect',
  checkboxes: 'multiselect',
  text: 'text',
  textarea: 'textarea',
  'file-upload': 'file',
  file: 'file',
  'yes-no': 'boolean',
  number: 'number',
};

const TEMPLATE_NAME = /^(?:cards|surveysResponses)\[[^\]]{1,100}\]\[baseTemplate\]$/;

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return m ? (m[1] ?? m[2] ?? '') : null;
}

/** Each `<input …>` tag of the page, in order (linear scan; an unclosed tag ends the scan). */
function* inputTags(page: string): Generator<string> {
  const lower = page.toLowerCase();
  let at = 0;
  for (;;) {
    const start = lower.indexOf('<input', at);
    if (start < 0) return;
    const end = lower.indexOf('>', start);
    if (end < 0) return;
    at = end + 1;
    if (end - start <= MAX_TAG_CHARS && /[\s/>]/.test(lower[start + 6] ?? '')) yield page.slice(start, end + 1);
  }
}

/** The questions of a Lever apply page, in page order. */
export function parseLeverQuestions(html: unknown): RawQuestion[] {
  if (typeof html !== 'string') return [];
  const out: RawQuestion[] = [];
  let templates = 0;
  for (const tag of inputTags(html.slice(0, MAX_PAGE_CHARS))) {
    const name = attr(tag, 'name');
    if (name === null || !TEMPLATE_NAME.test(decodeEntities(name))) continue;
    if (++templates > MAX_TEMPLATES) break;
    const value = attr(tag, 'value');
    if (value === null) continue;
    let json: unknown;
    try {
      json = JSON.parse(decodeEntities(value));
    } catch {
      continue;
    }
    for (const item of asArray(prop(asRecord(json), 'fields'), 100)) {
      const f = asRecord(item);
      const label = asString(prop(f, 'text'));
      if (label === null) continue;
      const type = asText(prop(f, 'type'));
      const kind = type !== null && Object.prototype.hasOwnProperty.call(KINDS, type) ? KINDS[type]! : 'text';
      const options = optionTexts(prop(f, 'options'), 'text');
      out.push({ label, kind, required: prop(f, 'required') === true, ...(options.length > 0 ? { options } : {}) });
    }
  }
  return out;
}
