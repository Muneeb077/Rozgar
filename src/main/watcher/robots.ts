/**
 * M5-3: a small robots.txt parser for the careers-page watcher. Its output is plain data, so it is
 * cached per host in `robots_cache` (7 days) as JSON.
 *
 * - Input is capped at {@link MAX_ROBOTS_BYTES} (100 KB); the rest is ignored.
 * - The group for `Rozgar` is used when the file has one; otherwise the `*` group (RFC 9309: the
 *   most specific group wins). Several groups for the same agent are merged.
 * - `Allow` / `Disallow` with `*` and a trailing `$`. The longest matching pattern wins; `Allow` wins
 *   a tie. An empty `Disallow:` allows everything.
 * - Matching uses the linear matcher of the ingestion crawler (`robotsMatch`): no backtracking.
 */
import { robotsMatch } from '../ingest/robots';

export const MAX_ROBOTS_BYTES = 100 * 1024;
/** Rules kept per file (the chosen group only). */
export const MAX_ROBOTS_RULES = 1000;
const MAX_PATTERN_CHARS = 500;
const MAX_PATH_CHARS = 2000;

export const ROBOTS_AGENT = 'rozgar';

/** Cached form: `[allow, pattern]` pairs of the chosen group. */
export interface RobotsRuleSet {
  v: 1;
  rules: Array<[boolean, string]>;
}

export const ALLOW_ALL_RULES: RobotsRuleSet = Object.freeze({ v: 1 as const, rules: [] as Array<[boolean, string]> });

function normalizePath(p: string): string {
  try {
    return encodeURI(decodeURI(p));
  } catch {
    return p;
  }
}

export function parseRobotsTxt(text: string, agent: string = ROBOTS_AGENT): RobotsRuleSet {
  const capped = text.length > MAX_ROBOTS_BYTES ? text.slice(0, MAX_ROBOTS_BYTES) : text;
  const groups: Array<{ agents: string[]; rules: Array<[boolean, string]> }> = [];
  let current: { agents: string[]; rules: Array<[boolean, string]> } | null = null;
  let lastWasAgent = false;
  for (const rawLine of capped.split(/\r\n|\r|\n/)) {
    const hash = rawLine.indexOf('#');
    const line = (hash === -1 ? rawLine : rawLine.slice(0, hash)).trim();
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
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
    if (value === '') continue;
    current.rules.push([key === 'allow', normalizePath(value).slice(0, MAX_PATTERN_CHARS)]);
  }
  const me = agent.toLowerCase();
  const mine = groups.filter((g) => g.agents.some((a) => a !== '*' && a !== '' && me.startsWith(a)));
  const chosen = mine.length > 0 ? mine : groups.filter((g) => g.agents.includes('*'));
  const seen = new Set<string>();
  const rules: Array<[boolean, string]> = [];
  for (const [allow, pattern] of chosen.flatMap((g) => g.rules)) {
    const key = `${allow ? 'A' : 'D'}${pattern}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rules.push([allow, pattern]);
    if (rules.length >= MAX_ROBOTS_RULES) break;
  }
  return { v: 1, rules };
}

/** Validates a cached value; anything malformed is null (the caller fetches robots.txt again). */
export function toRuleSet(value: unknown): RobotsRuleSet | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as { v?: unknown; rules?: unknown };
  if (v.v !== 1 || !Array.isArray(v.rules) || v.rules.length > MAX_ROBOTS_RULES) return null;
  const rules: Array<[boolean, string]> = [];
  for (const r of v.rules) {
    if (!Array.isArray(r) || r.length !== 2 || typeof r[0] !== 'boolean' || typeof r[1] !== 'string' || r[1].length > MAX_PATTERN_CHARS) return null;
    rules.push([r[0], r[1]]);
  }
  return { v: 1, rules };
}

/** Whether `pathWithQuery` (e.g. `/careers?x=1`) may be fetched. */
export function isPathAllowed(ruleSet: RobotsRuleSet, pathWithQuery: string): boolean {
  if (ruleSet.rules.length === 0) return true;
  if (pathWithQuery.length > MAX_PATH_CHARS) return false;
  const path = normalizePath(pathWithQuery || '/');
  if (path === '/robots.txt') return true;
  let best: [boolean, string] | null = null;
  for (const rule of ruleSet.rules) {
    if (!robotsMatch(rule[1], path)) continue;
    if (best === null || rule[1].length > best[1].length || (rule[1].length === best[1].length && rule[0] && !best[0])) best = rule;
  }
  return best === null || best[0];
}
