/**
 * M5-3: which new careers-page lines count as "tech mentions". Data, not logic: the built-in list is
 * below; the user adds words in Settings (`settings.watchlist.extraKeywords`).
 *
 * - Whole words only: a keyword never matches inside a longer word (`IT` is not in `ITEM`, `ai` not
 *   in `email`). Letters and digits on either side block a match; punctuation does not (`UX/UI`).
 * - Case-insensitive, except the entries marked `caseSensitive`: `IT` (so the pronoun "it" never
 *   counts) and `AI` (so French "j'ai" on bilingual Canadian pages never counts).
 * - A space inside a phrase matches a space, a hyphen or nothing: `full stack` matches "full stack",
 *   "full-stack" and "Fullstack".
 * - Noise: a line that mentions cookies, privacy, a newsletter or "©" is never a tech line, and
 *   neither is an all-caps line whose only match is `IT` ("IT IS EASY TO APPLY").
 */

export interface TechKeyword {
  /** Plain words; a space matches a space, a hyphen or nothing. `|` separates alternatives. */
  phrase: string;
  caseSensitive?: boolean;
}

export const TECH_KEYWORDS: readonly TechKeyword[] = Object.freeze([
  { phrase: 'engineer' },
  { phrase: 'engineers' },
  { phrase: 'engineering' },
  { phrase: 'developer' },
  { phrase: 'developers' },
  { phrase: 'programmer' },
  { phrase: 'programmers' },
  { phrase: 'software' },
  { phrase: 'devops' },
  { phrase: 'devsecops' },
  { phrase: 'SRE' },
  { phrase: 'site reliability' },
  { phrase: 'data scientist|data scientists|data science' },
  { phrase: 'data engineer|data engineers|data engineering' },
  { phrase: 'data analyst|data analysts|data analytics' },
  { phrase: 'machine learning' },
  { phrase: 'ML' },
  { phrase: 'MLOps' },
  { phrase: 'AI', caseSensitive: true },
  { phrase: 'artificial intelligence' },
  { phrase: 'cloud' },
  { phrase: 'QA' },
  { phrase: 'quality assurance' },
  { phrase: 'test automation' },
  { phrase: 'full stack' },
  { phrase: 'front end' },
  { phrase: 'back end' },
  { phrase: 'mobile' },
  { phrase: 'iOS' },
  { phrase: 'Android' },
  { phrase: 'security' },
  { phrase: 'cybersecurity' },
  { phrase: 'IT', caseSensitive: true },
  { phrase: 'sysadmin' },
  { phrase: 'system administrator|systems administrator' },
  { phrase: 'architect' },
  { phrase: 'architects' },
  { phrase: 'product manager|product managers|product owner|product owners' },
  { phrase: 'UX' },
  { phrase: 'UI' },
  { phrase: 'database' },
  { phrase: 'DBA' },
  { phrase: 'network' },
  { phrase: 'networking' },
  { phrase: 'embedded' },
  { phrase: 'firmware' },
  { phrase: 'programming' },
  { phrase: 'technical lead|tech lead' },
  { phrase: 'scrum master' },
  { phrase: 'business intelligence' },
  { phrase: 'informatique' },
  { phrase: 'développeur|développeuse|ingénieur|ingénieure|logiciel' },
]);

/** Lines containing any of these (case-insensitive) are never tech lines. */
export const NOISE_SUBSTRINGS: readonly string[] = Object.freeze(['cookie', '©', 'privacy', 'newsletter']);

const WORD_CHAR = '\\p{L}\\p{N}';

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A phrase as a regex source: escaped words, spaces as `[\s-]?`. */
function phraseSource(phrase: string): string {
  return phrase
    .split('|')
    .map((alt) =>
      alt
        .trim()
        .split(/\s+/)
        .map(escapeRegex)
        .join('[\\s\\-]?'),
    )
    .filter((s) => s !== '')
    .join('|');
}

function wholeWord(source: string, flags: string): RegExp {
  return new RegExp(`(?<![${WORD_CHAR}])(?:${source})(?![${WORD_CHAR}])`, flags);
}

export interface TechMatcher {
  /** True when the line mentions a tech role (and is not noise). */
  isTechLine(line: string): boolean;
}

/** Builds the matcher for the built-in list plus the user's extra keywords. */
export function createTechMatcher(extraKeywords: readonly string[] = [], keywords: readonly TechKeyword[] = TECH_KEYWORDS): TechMatcher {
  const insensitive = keywords.filter((k) => !k.caseSensitive).map((k) => phraseSource(k.phrase));
  for (const extra of extraKeywords) {
    const cleaned = extra.normalize('NFKC').trim().slice(0, 40);
    // An extra keyword is plain text: `|` is a literal here, never an alternative.
    if (cleaned.length >= 2) insensitive.push(cleaned.split(/\s+/).map(escapeRegex).join('[\\s\\-]?'));
  }
  const sensitiveNonIt = keywords.filter((k) => k.caseSensitive && k.phrase !== 'IT').map((k) => phraseSource(k.phrase));
  const hasIt = keywords.some((k) => k.caseSensitive && k.phrase === 'IT');

  const reInsensitive = insensitive.length > 0 ? wholeWord(insensitive.join('|'), 'iu') : null;
  const reSensitive = sensitiveNonIt.length > 0 ? wholeWord(sensitiveNonIt.join('|'), 'u') : null;
  const reIt = hasIt ? wholeWord('IT', 'u') : null;

  return {
    isTechLine(line) {
      const lower = line.toLowerCase();
      if (NOISE_SUBSTRINGS.some((n) => lower.includes(n))) return false;
      if (reInsensitive?.test(line) || reSensitive?.test(line)) return true;
      if (reIt?.test(line)) {
        // "IT" in an all-caps sentence is the pronoun ("IT IS EASY TO APPLY").
        return /\p{Ll}/u.test(line);
      }
      return false;
    },
  };
}
