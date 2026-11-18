/**
 * Round 6 (user decision 2026-11-17): the **content-word budget** for AI prose (cover-letter body
 * sentences and open-ended screening answers). Pure data + one helper, no AI.
 *
 * The rule: every word of a cited AI sentence must be one of
 *   1. a function word (`FUNCTION_WORDS`: articles, pronouns, auxiliaries, prepositions, conjunctions);
 *   2. a number (the number checks own it, with its unit and noun class: numbers.ts);
 *   3. a word of the **cited source** (the bullet + its heading, or the whole entry), with simple
 *      inflections (`lemmas`: plural, -s, -es, -ies, -ed, -ied, -ing, doubled consonants);
 *   4. a word of one of the user's **pool skills**;
 *   5. a word of the fixed generic list below (`GENERIC_PROSE_WORDS`), also with simple inflections.
 * Any other word drops the sentence. So a claim can only be made in the source's own words: "I am a
 * pr", "I grew up in Halifax", "near my apartment" or "at hooli" all carry a word the source does
 * not have. Words of one or two letters are counted too ("pr"), unless they are function words.
 *
 * Reviewing this list: it holds connectives, common work verbs, adjectives and nouns about software
 * work only. **Never add** words about nationality or citizenship, residence or places (live, home,
 * local, city, area, near, country, abroad, remote …), legal status or records, health or the body,
 * family or relationships, religion or beliefs, military service, age or identity (young, woman,
 * native …), or words that place the user in an organisation (employed, hired, staff, member, office,
 * behalf, firm, employer …). The function words leave out `he`/`she`/`his`/`her` and place or
 * time-of-residence adverbs (`near`, `nearby`, `still`, `never`, `left`). A word of those classes
 * can only come from the cited source. Tests: tests/unit/tailoring/round6-budget.test.ts checks
 * the excluded words against both lists.
 */

/** Function words: never a claim on their own. */
export const FUNCTION_WORDS: ReadonlySet<string> = new Set([
  // Articles, determiners, quantifiers
  'a', 'an', 'the', 'this', 'that', 'these', 'those', 'each', 'every', 'all', 'any', 'some', 'both', 'either',
  'neither', 'other', 'others', 'another', 'such', 'no', 'not', 'many', 'much', 'more', 'most', 'less', 'least',
  'few', 'fewer', 'several', 'same', 'one', 'ones',
  // Pronouns (no third-person singular: a sentence about another person is not about the user's work)
  'i', 'me', 'my', 'mine', 'myself', 'we', 'us', 'our', 'ours', 'ourselves', 'you', 'your', 'yours', 'it', 'its',
  'itself', 'they', 'them', 'their', 'theirs', 'themselves', 'what', 'which', 'who', 'whom', 'whose',
  "i'm", "i've", "i'd", "i'll", "we're", "we've", "it's", "that's", "don't", "didn't", "doesn't", "isn't",
  "wasn't", "can't", 'cannot', "won't", "couldn't", "wouldn't", "aren't", "weren't", "haven't", "hasn't",
  // Auxiliaries and modals
  'am', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'having', 'do', 'does', 'did',
  'doing', 'done', 'will', 'would', 'can', 'could', 'may', 'might', 'shall', 'should', 'must', 'get', 'got',
  // Prepositions
  'of', 'in', 'on', 'at', 'to', 'for', 'with', 'by', 'from', 'into', 'onto', 'over', 'under', 'through',
  'throughout', 'across', 'via', 'about', 'after', 'before', 'during', 'between', 'among', 'within', 'without',
  'against', 'around', 'per', 'than', 'as', 'like', 'up', 'out', 'off', 'upon', 'toward', 'towards', 'along',
  'alongside', 'beyond', 'above', 'below', 'behind', 'until', 'till', 'including', 'plus', 'versus', 'vs',
  // Conjunctions and connective adverbs
  'and', 'or', 'but', 'so', 'nor', 'yet', 'because', 'while', 'when', 'whenever', 'where', 'how', 'why', 'if',
  'then', 'also', 'too', 'though', 'although', 'since', 'once', 'whether', 'unless', 'thus', 'therefore',
  'however', 'moreover', 'furthermore', 'additionally', 'meanwhile', 'instead', 'rather', 'otherwise',
  'very', 'just', 'only', 'even', 'well', 'often', 'always', 'usually', 'again', 'there', 'here', 'now', 'then',
  'first', 'second', 'third', 'next', 'last', 'later', 'earlier', 'finally', 'overall', 'together', 'especially',
  'particularly', 'mainly', 'mostly', 'directly', 'fully', 'both', 'e.g', 'i.e', 'etc',
]);

/**
 * Generic words about software and project work. Base forms (inflections are matched by `lemmas`);
 * irregular forms are listed. Reviewed: none of the excluded classes in the header.
 */
export const GENERIC_PROSE_WORDS: ReadonlySet<string> = new Set([
  // Work verbs (base form; regular inflections match)
  'build', 'built', 'rebuild', 'rebuilt', 'design', 'redesign', 'develop', 'create', 'implement', 'write', 'wrote',
  'written', 'rewrite', 'rewrote', 'make', 'made', 'add', 'improve', 'reduce', 'increase', 'cut', 'speed', 'sped',
  'automate', 'test', 'deliver', 'ship', 'maintain', 'support', 'refactor', 'migrate', 'deploy', 'release',
  'optimize', 'optimise', 'integrate', 'connect', 'combine', 'extend', 'simplify', 'replace', 'remove', 'prevent',
  'catch', 'caught', 'find', 'found', 'fix', 'debug', 'resolve', 'solve', 'handle', 'review', 'document',
  'monitor', 'measure', 'track', 'analyze', 'analyse', 'evaluate', 'validate', 'verify', 'check', 'clean',
  'prepare', 'plan', 'organize', 'organise', 'coordinate', 'collaborate', 'communicate', 'present', 'explain',
  'share', 'help', 'assist', 'contribute', 'participate', 'learn', 'learnt', 'teach', 'taught', 'study',
  'research', 'prototype', 'experiment', 'explore', 'apply', 'use', 'work', 'run', 'ran', 'set', 'setup',
  'configure', 'enable', 'allow', 'let', 'keep', 'kept', 'ensure', 'provide', 'produce', 'achieve', 'complete',
  'finish', 'earn', 'volunteer', 'start', 'started', 'begin', 'began', 'launch', 'adopt', 'reuse',
  'save', 'store', 'cache', 'load', 'query', 'model', 'scale', 'serve', 'process', 'generate', 'report', 'focus',
  'enjoy', 'like', 'care', 'value', 'aim', 'strive', 'want', 'hope', 'bring', 'brought', 'take', 'took', 'taken',
  'give', 'gave', 'given', 'show', 'shown', 'demonstrate', 'gain', 'grow', 'expand', 'practice', 'practise',
  'iterate', 'own', 'handle', 'approach', 'break', 'broke', 'split', 'write', 'read', 'understand', 'understood',
  'think', 'thought', 'decide', 'choose', 'chose', 'compare', 'balance', 'prioritize', 'prioritise', 'follow',
  'pair', 'review', 'mentor', 'upgrade', 'introduce', 'establish', 'define', 'perform', 'execute', 'conduct',
  'streamline', 'standardize', 'standardise', 'unify', 'reproduce', 'isolate', 'trace', 'profile', 'tune',
  'benchmark', 'inspect', 'audit', 'detect', 'flag', 'alert', 'notify', 'schedule', 'publish', 'package',
  'bundle', 'compile', 'render', 'display', 'visualize', 'visualise', 'parse', 'convert', 'transform', 'sync',
  'synchronize', 'authenticate', 'authorize', 'encrypt', 'secure', 'protect', 'harden', 'limit', 'retry',
  'recover', 'restore', 'backup', 'automatically', 'manually', 'quickly', 'reliably', 'safely', 'easily',
  'efficiently', 'consistently', 'carefully', 'clearly', 'closely', 'regularly', 'continuously', 'successfully',
  // Generic nouns about work
  'work', 'project', 'product', 'feature', 'change', 'release', 'version', 'system', 'service', 'application',
  'app', 'tool', 'tooling', 'code', 'codebase', 'software', 'program', 'platform', 'interface', 'component',
  'module', 'library', 'framework', 'stack', 'backend', 'frontend', 'server', 'client', 'database', 'data',
  'dataset', 'schema', 'table', 'api', 'endpoint', 'request', 'response', 'page', 'screen', 'view', 'form',
  'dashboard', 'report', 'workflow', 'pipeline', 'process', 'step', 'task', 'job', 'issue', 'bug', 'problem',
  'challenge', 'solution', 'approach', 'design', 'architecture', 'pattern', 'practice', 'standard', 'quality',
  'performance', 'reliability', 'stability', 'security', 'accuracy', 'coverage', 'speed', 'latency', 'load',
  'traffic', 'cost', 'time', 'result', 'outcome', 'impact', 'goal', 'requirement', 'detail', 'edge', 'case',
  'error', 'failure', 'test', 'testing', 'suite', 'unit', 'integration', 'automation', 'deployment', 'build',
  'environment', 'configuration', 'setup', 'logic', 'state', 'event', 'message', 'queue', 'job', 'log', 'logging',
  'metric', 'alerting', 'monitoring', 'documentation', 'doc', 'guide', 'template', 'script', 'command', 'file',
  'user', 'customer', 'team', 'teammate', 'colleague', 'developer', 'engineer', 'stakeholder', 'reviewer',
  'experience', 'skill', 'knowledge', 'strength', 'interest', 'responsibility', 'role', 'part',
  'way', 'thing', 'kind', 'type', 'example', 'idea', 'option', 'decision', 'tradeoff', 'trade-off', 'feedback',
  'review', 'improvement', 'end', 'start', 'scale', 'level', 'stage', 'layer', 'runtime', 'peak', 'rest',
  'course', 'coursework', 'assignment', 'term', 'semester', 'lab', 'class', 'study', 'science', 'engineering',
  'research', 'analysis', 'model', 'algorithm', 'structure', 'operation', 'maintenance', 'support', 'help',
  'communication', 'collaboration', 'ownership', 'attention', 'care', 'habit', 'focus', 'clarity', 'mind',
  // Generic adjectives
  'new', 'small', 'large', 'big', 'simple', 'complex', 'clear', 'clean', 'reliable', 'robust', 'stable', 'secure',
  'fast', 'faster', 'quick', 'slow', 'efficient', 'scalable', 'maintainable', 'readable', 'reusable', 'modular',
  'flexible', 'consistent', 'accurate', 'correct', 'safe', 'automated', 'manual', 'internal', 'external',
  'shared', 'common', 'core', 'main', 'key', 'important', 'useful', 'practical', 'real', 'hands-on', 'end-to-end',
  'full', 'full-stack', 'whole', 'entire', 'existing', 'previous', 'recent', 'current', 'daily', 'weekly',
  'regular', 'careful', 'thorough', 'detailed', 'good', 'better', 'best', 'strong', 'solid', 'careful', 'open',
  'technical', 'functional', 'visual', 'interactive', 'responsive', 'accessible', 'dependable', 'repeatable',
  'predictable', 'measurable', 'different', 'various', 'multiple', 'specific', 'similar', 'related',
  'difficult', 'hard', 'easy', 'easier', 'tricky', 'proud', 'happy', 'glad', 'interested', 'excited', 'able',
  'responsible', 'possible', 'early', 'late', 'long', 'short', 'high', 'low', 'higher',
  'lower', 'wrong', 'production', 'staging',
  // Added in the round-6 quality gate (natural paraphrases of the fixture pool; all neutral).
  'hold', 'held', 'centre', 'center', 'longer', 'guideline', 'watch', 'authentication', 'cover', 'rely', 'stop', 'wire',
  'reach', 'power', 'route', 'fetch', 'receive', 'expose', 'wrap', 'hook', 'plug', 'push', 'pull', 'merge',
  'commit', 'branch', 'repository', 'repo', 'ticket', 'demo', 'catch', 'avoid', 'turn', 'become', 'became', 'mean', 'meant',
  // Added in M3-0a (B2-H03): very common neutral words the inflection rule misses ("using") or about
  // software access ("login"); none of the excluded classes.
  'using', 'used', 'login', 'logins', 'logout', 'log-in', 'sign-in', 'signin', 'sign-on',
  'billing', 'simpler', 'simplest', 'smoother', 'easiest', 'clearer',
]);

/** Words an education citation may add on top of the generic list ("I graduated from …"). */
export const EDUCATION_WORDS: readonly string[] = ['graduate', 'graduated'];

/**
 * Simple inflections of a word (the word itself, plural, -s, -es, -ies, -ed, -ied, -ing, doubled
 * consonants). Two words match when they share one of these forms ("tested" = "tests" = "test").
 */
export function lemmas(w: string): string[] {
  const out = new Set([w]);
  if (w.length > 4 && w.endsWith('ies')) out.add(`${w.slice(0, -3)}y`);
  if (w.length > 4 && w.endsWith('ied')) out.add(`${w.slice(0, -3)}y`);
  if (w.length > 3 && w.endsWith('es')) out.add(w.slice(0, -2));
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) out.add(w.slice(0, -1));
  for (const suf of ['ed', 'ing']) {
    if (w.length > suf.length + 2 && w.endsWith(suf)) {
      const b = w.slice(0, -suf.length);
      out.add(b);
      out.add(`${b}e`);
      if (/([b-df-hj-np-tv-z])\1$/.test(b)) out.add(b.slice(0, -1));
    }
  }
  return [...out];
}

/** All inflection forms of a set of words, for `lemmas` lookups. */
export function lemmaSet(ws: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const w of ws) for (const l of lemmas(w)) out.add(l);
  return out;
}

/** True when `w` shares a simple inflection form with a word of `known` (a `lemmaSet`). */
export const knownForm = (w: string, known: ReadonlySet<string>): boolean => lemmas(w).some((l) => known.has(l));

/** The generic words' forms (computed once). */
export const GENERIC_FORMS: ReadonlySet<string> = lemmaSet(GENERIC_PROSE_WORDS);
