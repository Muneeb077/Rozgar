/**
 * Minimal robots.txt (RFC 9309) matcher: the group for `rozgar` (else `*`), `Allow` / `Disallow`
 * with `*` and `$`, longest match wins, `Allow` wins ties. Input is capped (RFC 9309 asks for at least
 * 500 KiB); unparseable lines are ignored. Every rule up to that cap is kept (B1-RA02: dropping a
 * `Disallow` would fail open). Rules are compiled once; matching a path costs at most one pass per rule,
 * and the total work per robots.txt is capped: once spent, `exhausted()` turns true and the caller stops
 * crawling with a "robots.txt too complex" warning (B1-RA05) rather than reporting pages as disallowed.
 */
export const MAX_ROBOTS_CHARS = 512 * 1024;

/**
 * The former rule cap (B1-A08). Not a cap any more (B1-RA02): all rules within `MAX_ROBOTS_CHARS` are
 * kept. Exported for tests that build robots files "beyond the old cap".
 */
export const MAX_ROBOTS_RULES = 1000;
/** Paths longer than this are not matched; they count as disallowed. */
export const MAX_ROBOTS_PATH = 2000;
/**
 * Work one `RobotsRules` may spend in total, in units of roughly a nanosecond. Charged by the work
 * actually done (B1-RA2-05): each rule checked costs `RULE_COST`, plus `PREFIX_CHAR_COST` per
 * character its prefix test compared (up to the first difference: an ordinary rule that differs
 * early costs a few units); a wildcard rule whose prefix matches also costs path + pattern (native
 * `indexOf` scans). Ordinary robots files up to the 512 KiB cap stay well below it over a 50-page
 * crawl (1,000 links); a hostile one spends it in under a second and stops the crawl (`exhausted()`),
 * so it can never stall the main process.
 */
export const ROBOTS_WORK_BUDGET = 500_000_000;
const RULE_COST = 4;
const PREFIX_CHAR_COST = 4;

interface Rule {
  allow: boolean;
  /** The pattern as written (normalized); its length decides precedence. */
  pattern: string;
  anchored: boolean;
  /** The pattern split at `*` (the trailing `$` removed). */
  segments: string[];
}

export interface RobotsRules {
  /** False for a disallowed path, and for every path once `exhausted()` (fail closed). */
  isAllowed(pathWithQuery: string): boolean;
  /** The work budget is spent: the answers are no longer real; stop crawling. */
  exhausted(): boolean;
}

export const ALLOW_ALL: RobotsRules = { isAllowed: () => true, exhausted: () => false };
export const DISALLOW_ALL: RobotsRules = { isAllowed: () => false, exhausted: () => false };

function compileRule(pattern: string, allow: boolean): Rule {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  return { allow, pattern, anchored, segments: body.split('*') };
}

/**
 * Glob match of a compiled rule: the first segment is a prefix, each further segment is found
 * leftmost-first with `indexOf` (greedy leftmost is optimal when `*` is the only wildcard), and with
 * `$` the last segment must end the path. One pass over the path per rule, no backtracking.
 */
function matchRule(rule: Rule, path: string): boolean {
  const segs = rule.segments;
  const first = segs[0]!;
  if (segs.length === 1) return rule.anchored ? path === first : path.startsWith(first);
  if (!path.startsWith(first)) return false;
  let pos = first.length;
  for (let k = 1; k < segs.length - 1; k++) {
    const seg = segs[k]!;
    if (seg === '') continue;
    const at = path.indexOf(seg, pos);
    if (at === -1) return false;
    pos = at + seg.length;
  }
  const last = segs[segs.length - 1]!;
  if (rule.anchored) return path.length - last.length >= pos && path.endsWith(last);
  return last === '' || path.indexOf(last, pos) !== -1;
}

/**
 * Whether `path` matches a robots pattern: a prefix match where `*` matches any run and a trailing
 * `$` anchors the end. Linear in `path` + `pattern`.
 */
export function robotsMatch(pattern: string, path: string): boolean {
  return matchRule(compileRule(pattern, false), path);
}

/** Length of the common prefix of `path` and `prefix` (at most `prefix.length`). */
function commonPrefix(path: string, prefix: string): number {
  const n = Math.min(path.length, prefix.length);
  let i = 0;
  while (i < n && path.charCodeAt(i) === prefix.charCodeAt(i)) i++;
  return i;
}

function normalizePath(p: string): string {
  // Compare in percent-encoded form, as RFC 9309 §2.2.2 does.
  try {
    return encodeURI(decodeURI(p));
  } catch {
    return p;
  }
}

export function parseRobots(text: string, agent = 'rozgar'): RobotsRules {
  const lines = text.slice(0, MAX_ROBOTS_CHARS).replace(/\r\n?/g, '\n').split('\n');
  const groups: { agents: string[]; rules: Rule[] }[] = [];
  let current: { agents: string[]; rules: Rule[] } | null = null;
  let lastWasAgent = false;
  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === 'user-agent') {
      if (!lastWasAgent || current === null) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (current === null || (key !== 'allow' && key !== 'disallow')) continue;
    if (value === '') continue; // `Disallow:` with no path allows everything.
    const pattern = normalizePath(value).slice(0, 500);
    current.rules.push(compileRule(pattern, key === 'allow'));
  }
  const mine = groups.filter((g) => g.agents.some((a) => a !== '*' && a !== '' && agent.toLowerCase().startsWith(a)));
  const chosen = mine.length > 0 ? mine : groups.filter((g) => g.agents.includes('*'));
  // Compiled once; duplicates removed. All rules are kept (bounded by MAX_ROBOTS_CHARS).
  const unique = new Map<string, Rule>();
  for (const r of chosen.flatMap((g) => g.rules)) {
    const key = `${r.allow ? 'A' : 'D'}${r.pattern}`;
    if (!unique.has(key)) unique.set(key, r);
  }
  const rules = [...unique.values()];
  if (rules.length === 0) return ALLOW_ALL;
  let budget = ROBOTS_WORK_BUDGET;
  return {
    exhausted: () => budget <= 0,
    isAllowed(pathWithQuery: string): boolean {
      if (pathWithQuery.length > MAX_ROBOTS_PATH) return false;
      const path = normalizePath(pathWithQuery);
      if (path === '/robots.txt') return true;
      if (path.length > MAX_ROBOTS_PATH) return false;
      let best: Rule | null = null;
      for (const r of rules) {
        if (budget <= 0) return false;
        const first = r.segments[0]!;
        // A prefix test costs the characters compared; only a wildcard rule past its prefix scans the path.
        const common = commonPrefix(path, first);
        budget -= RULE_COST + PREFIX_CHAR_COST * common;
        if (common !== first.length) continue;
        if (r.segments.length > 1) budget -= path.length + r.pattern.length;
        if (!matchRule(r, path)) continue;
        if (
          best === null ||
          r.pattern.length > best.pattern.length ||
          (r.pattern.length === best.pattern.length && r.allow && !best.allow)
        ) {
          best = r;
        }
      }
      return best === null || best.allow;
    },
  };
}
