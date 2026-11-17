/**
 * Deterministic match score (no AI): extracted job skills vs. the content pool.
 *
 * - A job skill is **matched** only when the pool backs it as a skill (B2-B10):
 *   1. it equals a pool skill or a word / phrase of the Skills section (aliases resolved,
 *      `Postgres` = `PostgreSQL`, `NodeJS` = `Node.js`); or
 *   2. it is a known technology (lexicon term) that a pool item names, where an ordinary word never
 *      stands in for a technology ("go live" is not Go); or
 *   3. it is a phrase of two or more words that starts and ends with a non-stop word and occurs in
 *      a pool item ("data validation"). A single ordinary word of a bullet is never evidence.
 *   The matched name shown is the pool's spelling.
 * - Stop words and very common words ("the", "and", "with") are not skills and are discarded, so a
 *   posting that steers its own extraction to ordinary words cannot raise its score.
 * - Everything else is **missing** (shown to the user, never added to the resume).
 * - Score = round(100 × (2·required matched + nice matched) / (2·required + nice)); 0 when the
 *   posting names no skills.
 * - Hostile extractions (sentences, URLs, very long strings) are discarded before scoring.
 */
import { createHash } from 'node:crypto';
import type { ContentItem } from '../../shared/contracts/content';
import { poolSkills } from '../resume/skills';
import { canonicalSkillKey, TECH_TERM_WORDS } from '../tailoring/lexicon';
import { termContext, termGrounded, type TermContext } from '../tailoring/terms';
import { clean, words } from '../tailoring/text';
import type { ScoreExtraction } from './prompt';

export interface PoolEvidence {
  /** Keys of pool skills, Skills-section words and phrases, and 2–3 word phrases of the pool text. */
  keys: Set<string>;
  /** The subset of `keys` that comes from the Skills section (backs a single-word skill). */
  skillKeys: Set<string>;
  /** The pool text, for lexicon terms (an ordinary word does not back a technology). */
  text: TermContext;
  /** key → pool spelling (pool skills first). */
  names: Map<string, string>;
  hash: string;
}

export interface MatchResult {
  score: number;
  matchedSkills: string[];
  missingSkills: string[];
}

const MAX_SKILL_WORDS = 6;

/** Words that are never a skill by themselves and never make a phrase one. */
const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'by', 'at', 'from', 'as', 'into', 'so', 'that',
  'this', 'it', 'its', 'is', 'are', 'was', 'were', 'be', 'been', 'which', 'while', 'across', 'through', 'using', 'via',
  'over', 'their', 'our', 'your', 'you', 'we', 'us', 'i', 'my', 'every', 'each', 'all', 'any', 'can', 'could', 'will',
  'would', 'should', 'must', 'may', 'never', 'not', 'no', 'yes', 'have', 'has', 'had', 'do', 'does', 'did', 'but',
  'if', 'then', 'than', 'also', 'more', 'most', 'some', 'other', 'such', 'about', 'up', 'out', 'new', 'etc', 'who',
  'what', 'when', 'where', 'how', 'why', 'well', 'very', 'good', 'great', 'strong', 'able', 'ability',
]);

const LEXICON_KEYS = new Map(TECH_TERM_WORDS.map((t) => [canonicalSkillKey(t.term), t] as const));

const isStop = (w: string) => STOP_WORDS.has(w) || /^\d+$/.test(w);

/** A plausible skill name, cleaned; null for sentences, URLs and markup. */
export function cleanSkill(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = clean(raw).replace(/\s+/g, ' ').trim();
  if (s.length === 0 || s.length > 60) return null;
  if (/https?:|www\.|[<>{}`\\]|\n/i.test(s)) return null;
  if (words(s).length === 0 || words(s).length > MAX_SKILL_WORDS) return null;
  return s;
}

/** Evidence for matching, plus a hash that changes whenever the pool's text changes. */
export function poolEvidence(pool: readonly ContentItem[]): PoolEvidence {
  const keys = new Set<string>();
  const skillKeys = new Set<string>();
  const names = new Map<string, string>();
  const h = createHash('sha256');
  const items = pool.filter((i) => i.section !== 'contact').sort((a, b) => a.id.localeCompare(b.id));
  for (const s of poolSkills(pool)) {
    const k = canonicalSkillKey(s);
    keys.add(k);
    skillKeys.add(k);
    if (!names.has(k)) names.set(k, s);
  }
  const texts: string[] = [];
  for (const i of items) {
    h.update(`${i.id}\u0000${i.section}\u0000${i.text}\u0000${i.fields.title ?? ''}\u0001`);
    const text = `${i.text} ${i.fields.title ?? ''}`;
    texts.push(text);
    const w = words(text);
    const inSkills = i.section === 'skills';
    for (let n = 1; n <= 3; n++) {
      for (let j = 0; j + n <= w.length; j++) {
        const gram = w.slice(j, j + n);
        // A phrase starts and ends with a real word ("data validation", not "the team").
        if (isStop(gram[0]!) || isStop(gram[n - 1]!)) continue;
        // Outside the Skills section a single ordinary word is not evidence of a skill.
        if (n === 1 && !inSkills) continue;
        const key = canonicalSkillKey(gram.join(' '));
        keys.add(key);
        if (inSkills) skillKeys.add(key);
      }
    }
  }
  return { keys, skillKeys, text: termContext(texts.join(' \n ')), names, hash: h.digest('hex') };
}

export function computeMatch(extraction: ScoreExtraction, evidence: PoolEvidence): MatchResult {
  const seen = new Set<string>();
  const matched: string[] = [];
  const missing: string[] = [];
  let total = 0;
  let got = 0;
  const take = (list: readonly unknown[], weight: number) => {
    for (const raw of list) {
      const s = cleanSkill(raw);
      if (!s) continue;
      const k = canonicalSkillKey(s);
      if (k === '' || seen.has(k)) continue;
      const w = words(s);
      // Stop words and bare numbers are not skills (a posting cannot score with "the", "and", "with").
      if (w.every(isStop)) continue;
      const phrase = w.length > 1 && !isStop(w[0]!) && !isStop(w[w.length - 1]!);
      seen.add(k);
      total += weight;
      const lex = LEXICON_KEYS.get(k);
      const backed = evidence.names.has(k) || (lex ? termGrounded(evidence.text, lex) : evidence.skillKeys.has(k) || (phrase && evidence.keys.has(k)));
      if (backed) {
        got += weight;
        matched.push((evidence.names.get(k) ?? s).slice(0, 100));
      } else {
        missing.push(s.slice(0, 100));
      }
    }
  };
  take(extraction.requiredSkills, 2);
  take(extraction.niceToHaveSkills, 1);
  const score = total === 0 ? 0 : Math.round((100 * got) / total);
  return { score, matchedSkills: matched.slice(0, 200), missingSkills: missing.slice(0, 200) };
}
