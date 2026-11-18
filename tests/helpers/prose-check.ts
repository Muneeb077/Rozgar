/**
 * Round 5 (cited prose): helpers that run the earlier "uncited sentence against the pool text" tests
 * through the cited verifier.
 *
 * - `wholePoolChecker`: the pool text becomes one bullet of one entry (no title, organisation or
 *   location) and every sentence cites that bullet. This is the most permissive source a sentence can
 *   cite for word-level checks (every pool word is in it), and it gives no posting-name allowance (the
 *   entry has no fields). A sentence dropped here is dropped for any real citation.
 * - `anyCitationKeeps`: true when at least one entry or bullet of a real pool keeps the sentence.
 */
import type { ContentItem } from '../../src/shared/contracts/content';
import { checkCitedParagraphs, createDraftChecker, type DraftCheckInput, type Violation } from '../../src/main/tailoring';
import type { GroundingIssue } from '../../src/shared/contracts/tailoring';

export interface WholePoolInput {
  poolText: string;
  /** Only its `Company:` line is used, when `companyName` is not given (as the old checker did). */
  jobText?: string;
  jobTitle?: string;
  companyName?: string;
  jobLocations?: readonly (string | null | undefined)[];
  extraTerms?: readonly string[];
  kind?: 'letter' | 'answer';
}

const src = { source: { kind: 'tex' as const, ref: 'whole-pool' }, locked: false, pinned: false };
export const WHOLE = 'whole';
export const WHOLE_BULLET = 'whole.b';

export function wholePool(poolText: string): ContentItem[] {
  return [
    { id: WHOLE, parentId: null, section: 'experience', text: '', fields: {}, order: 0, ...src },
    { id: WHOLE_BULLET, parentId: WHOLE, section: 'experience', text: poolText, fields: {}, order: 0, ...src },
  ];
}

function toInput(i: WholePoolInput): DraftCheckInput {
  const companyName = i.companyName ?? /^Company:[ \t]*(.+)$/m.exec(i.jobText ?? '')?.[1] ?? '';
  return {
    pool: wholePool(i.poolText),
    companyName,
    ...(i.jobTitle !== undefined ? { jobTitle: i.jobTitle } : {}),
    ...(i.jobLocations ? { jobLocations: i.jobLocations } : {}),
    ...(i.extraTerms ? { extraTerms: i.extraTerms } : {}),
    ...(i.kind ? { kind: i.kind } : {}),
  };
}

export function wholePoolChecker(i: WholePoolInput): { sentence(s: string): Violation | null } {
  const c = createDraftChecker(toInput(i));
  return { sentence: (s) => c.sentence(s, WHOLE_BULLET) };
}

/** The old `checkDraftParagraphs` shape: paragraphs of prose, every sentence citing the whole-pool bullet. */
export function wholePoolParagraphs(paragraphs: readonly string[], i: WholePoolInput): { text: string; issues: GroundingIssue[] } {
  const r = checkCitedParagraphs(
    paragraphs.map((p) => ({ sentences: [{ cites: WHOLE_BULLET, text: p }] })),
    toInput(i),
  );
  return { text: r.paragraphs.join('\n\n'), issues: r.issues };
}

/** Every citable id of a pool (entries and bullets, contact excluded). */
export const citableIds = (pool: readonly ContentItem[]): string[] => pool.filter((p) => p.section !== 'contact').map((p) => p.id);

/** True when some entry or bullet of the pool keeps the sentence (the most favourable citation). */
export function anyCitationKeeps(input: DraftCheckInput, s: string): boolean {
  const c = createDraftChecker(input);
  return citableIds(input.pool).some((id) => c.sentence(s, id) === null);
}
