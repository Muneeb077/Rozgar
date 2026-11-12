import type { Province, RemoteType } from '../../shared/contracts';
import {
  CANADA_NAMES,
  CANADIAN_CITIES,
  FOREIGN_CITIES,
  FOREIGN_REGIONS,
  GLOBAL_WORDS,
  HYBRID_WORDS,
  NOISE_WORDS,
  ONSITE_WORDS,
  PROVINCE_CODES,
  PROVINCE_NAMES,
  REMOTE_WORDS,
  US_STATES,
} from './location-data';
import { foldWords, hasPhrase } from './text';

/**
 * Canadian location parsing (SYSTEM_DESIGN §2 "Normalize"). Postings are kept when a Canadian place is
 * named (or the source says the posting is in Canada), dropped when only non-Canadian places are named
 * (US-only and remote-US postings), and kept as `unknown` when nothing recognizable is named.
 */

export type CanadaVerdict = 'yes' | 'no' | 'unknown';
export type WorkplaceHint = 'remote' | 'hybrid' | 'onsite';

export interface LocationHints {
  /** Country the source attaches to the posting (Lever `country`, Ashby address country), any form. */
  country?: string | null;
  /** Workplace type the source attaches to the posting (Lever/Ashby `workplaceType`). */
  workplace?: WorkplaceHint | null;
}

export interface ParsedLocation {
  canada: CanadaVerdict;
  city: string | null;
  province: Province | null;
  remote: RemoteType;
}

type Entity =
  | { kind: 'canada' }
  | { kind: 'province'; province: Province }
  | { kind: 'city'; name: string; province: Province; ambiguous: boolean }
  | { kind: 'foreign_region' }
  | { kind: 'foreign_city'; display: string }
  | { kind: 'ca_code' }
  | { kind: 'global' }
  | { kind: 'unknown'; display: string };

interface Group {
  entities: Entity[];
  remote: boolean;
  /** The group starts with the remote keyword (`Remote US`, `Remote: USA, UK`), unqualified by `(...)`. */
  leadingRemote: boolean;
  hybrid: boolean;
  onsite: boolean;
}

type GroupVerdict = 'yes' | 'no' | 'ambiguous' | 'unknown' | 'none';

function classifyPhrase(words: string): Entity | null {
  if (words === '') return null;
  if (CANADA_NAMES.has(words)) return { kind: 'canada' };
  const provinceName = PROVINCE_NAMES[words];
  if (provinceName) return { kind: 'province', province: provinceName };
  const provinceCode = PROVINCE_CODES[words];
  if (provinceCode) return { kind: 'province', province: provinceCode };
  const city = CANADIAN_CITIES[words];
  if (city) return { kind: 'city', name: city.name, province: city.province, ambiguous: city.ambiguous ?? false };
  if (words === 'ca') return { kind: 'ca_code' };
  if (US_STATES.has(words) || FOREIGN_REGIONS.has(words)) return { kind: 'foreign_region' };
  if (FOREIGN_CITIES.has(words)) return { kind: 'foreign_city', display: titleCase(words) };
  if (GLOBAL_WORDS.has(words)) return { kind: 'global' };
  return null;
}

const isRegion = (e: Entity | null): boolean =>
  e !== null && (e.kind === 'canada' || e.kind === 'province' || e.kind === 'foreign_region' || e.kind === 'ca_code');

function titleCase(words: string): string {
  return words.replace(/\b\p{L}/gu, (ch) => ch.toUpperCase());
}

function stripPhrases(words: string, phrases: readonly string[]): { words: string; found: boolean } {
  let found = false;
  let out = ` ${words} `;
  // Longest first so `fully remote` is removed before `remote`.
  for (const p of [...phrases].sort((a, b) => b.length - a.length)) {
    while (out.includes(` ${p} `)) {
      found = true;
      out = out.replace(` ${p} `, ' ');
    }
  }
  return { words: out.trim().replace(/\s+/g, ' '), found };
}

function classifyToken(raw: string, group: Group): Entity[] {
  let words = foldWords(raw);
  if (words === '') return [];
  const direct = classifyPhrase(words);
  if (direct) return [direct];

  const remote = stripPhrases(words, REMOTE_WORDS);
  const hybrid = stripPhrases(remote.words, HYBRID_WORDS);
  const onsite = stripPhrases(hybrid.words, ONSITE_WORDS);
  group.remote ||= remote.found;
  group.hybrid ||= hybrid.found;
  group.onsite ||= onsite.found;
  const keywordsRemoved = remote.found || hybrid.found || onsite.found;
  words = onsite.words;
  if (words === '') return [];

  const afterKeywords = classifyPhrase(words);
  if (afterKeywords) return [afterKeywords];

  const meaningful = words
    .split(' ')
    .filter((w) => !NOISE_WORDS.has(w))
    .join(' ');
  if (meaningful === '') return [];
  const afterNoise = classifyPhrase(meaningful);
  if (afterNoise) return [afterNoise];

  // `Toronto Ontario`, `Moose Jaw SK`, `Canada Remote` (already stripped): split city + region.
  const parts = meaningful.split(' ');
  for (let k = 1; k < parts.length; k++) {
    const right = classifyPhrase(parts.slice(k).join(' '));
    if (!isRegion(right) || right === null) continue;
    const leftWords = parts.slice(0, k).join(' ');
    const left = classifyPhrase(leftWords) ?? { kind: 'unknown', display: titleCase(leftWords) };
    return [left, right];
  }
  const display = keywordsRemoved || meaningful !== words ? titleCase(meaningful) : raw.trim().replace(/\s+/g, ' ');
  return [{ kind: 'unknown', display: display.slice(0, 100) }];
}

/** Splits on `;`, `|`, `/`, newlines, ` or ` / ` ou ` — but not inside parentheses or brackets. */
function splitGroups(text: string): string[] {
  const groups: string[] = [];
  let depth = 0;
  let current = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (ch === '(' || ch === '[') depth++;
    if ((ch === ')' || ch === ']') && depth > 0) depth--;
    if (depth === 0) {
      if (ch === ';' || ch === '|' || ch === '/' || ch === '\n' || ch === '•') {
        groups.push(current);
        current = '';
        continue;
      }
      const rest = text.slice(i, i + 4).toLowerCase();
      if (rest === ' or ' || rest === ' ou ') {
        groups.push(current);
        current = '';
        i += 3;
        continue;
      }
    }
    current += ch;
  }
  groups.push(current);
  return groups.map((g) => g.trim()).filter((g) => g !== '');
}

const KEYWORD_ALT = 'remote|hybrid|hybride|t[ée]l[ée]travail|on-?site';

function splitTokens(group: string): string[] {
  let g = group;
  // Workday style: `CA-ON-Toronto`, `CAN-QC-Montreal`, `US-CA-San Francisco`.
  g = g.replace(/\b(CAN?|USA?)-([A-Z]{2})-([^,;|]+)/gi, (_m, country: string, region: string, city: string) => {
    const isCanada = country.toLowerCase().startsWith('ca') && country.length === 2 ? true : country.toLowerCase() === 'can';
    return `${city}, ${region}, ${isCanada ? 'Canada' : 'USA'}`;
  });
  // `Remote-Canada`, `Canada-Remote`, `Remote: Canada`.
  g = g.replace(new RegExp(`\\b(${KEYWORD_ALT})\\s*[-–—:]\\s*`, 'gi'), '$1, ');
  g = g.replace(new RegExp(`\\s*[-–—:]\\s*(${KEYWORD_ALT})\\b`, 'gi'), ', $1');
  return g
    .split(/[,()[\]·]|\s[-–—]\s|\s[-–—]$|^[-–—]\s/)
    .map((t) => t.trim())
    .filter((t) => t !== '');
}

function parseGroup(text: string): Group {
  const group: Group = { entities: [], remote: false, leadingRemote: false, hybrid: false, onsite: false };
  for (const token of splitTokens(text)) group.entities.push(...classifyToken(token, group));
  const folded = foldWords(text);
  group.leadingRemote =
    !/[([]/.test(text) && REMOTE_WORDS.some((w) => folded === w || folded.startsWith(`${w} `));
  return group;
}

function groupVerdict(g: Group): GroupVerdict {
  const has = (k: Entity['kind']) => g.entities.some((e) => e.kind === k);
  const certainCity = g.entities.some((e) => e.kind === 'city' && !e.ambiguous);
  if (has('canada') || has('province')) return 'yes';
  // `Toronto, CA` reads as Canada; `San Francisco, CA` as California.
  if (has('ca_code')) return certainCity && !has('foreign_city') && !has('foreign_region') ? 'yes' : 'no';
  if (has('foreign_region') || has('foreign_city')) return 'no';
  if (certainCity) return 'yes';
  if (has('city')) return 'ambiguous';
  if (has('unknown') || has('global')) return 'unknown';
  return 'none';
}

/**
 * The city and province of a group. A city only ever comes from the gazetteer (`CANADIAN_CITIES`,
 * matched case- and accent-insensitively): free text before a province (`must reside in BC`,
 * `open to candidates in AB`) is not a place name, so it leaves the city null and keeps the
 * province (B1-RA2-06).
 */
function groupPlace(g: Group): { city: string | null; province: Province | null } {
  const provinces = g.entities.flatMap((e) => (e.kind === 'province' ? [e.province] : []));
  for (const e of g.entities) {
    if (e.kind !== 'city') continue;
    const province = provinces.length === 0 || provinces.includes(e.province) ? e.province : (provinces[0] ?? e.province);
    return { city: e.name, province };
  }
  return { city: null, province: provinces[0] ?? null };
}

function hintCountry(country: string | null | undefined): 'ca' | 'foreign' | null {
  if (country == null) return null;
  const w = foldWords(country);
  if (w === '') return null;
  if (w === 'ca' || w === 'can' || w === 'canada') return 'ca';
  return 'foreign';
}

/**
 * Parses one or more location strings (primary first). `hints` come from structured source fields and
 * only fill gaps: an explicit non-Canadian location in the text beats a `CA` country hint.
 */
export function parseLocation(input: string | readonly (string | null | undefined)[], hints: LocationHints = {}): ParsedLocation {
  const texts = (typeof input === 'string' ? [input] : input)
    .filter((t): t is string => typeof t === 'string')
    .map((t) => t.slice(0, 1000));
  const groups = texts.flatMap(splitGroups).slice(0, 100).map(parseGroup);
  const verdicts = groups.map(groupVerdict);
  const country = hintCountry(hints.country);

  let canada: CanadaVerdict;
  if (verdicts.includes('yes')) canada = 'yes';
  else if (country === 'ca') {
    const explicitForeignOnly = verdicts.length > 0 && verdicts.every((v) => v === 'no');
    canada = explicitForeignOnly ? 'no' : 'yes';
  } else if (country === 'foreign' || verdicts.includes('no')) canada = 'no';
  else canada = 'unknown';

  let city: string | null = null;
  let province: Province | null = null;
  if (canada === 'yes') {
    const resolved = (v: GroupVerdict) => v === 'yes' || (v === 'ambiguous' && !verdicts.includes('yes'));
    const candidates = groups.filter((_g, i) => resolved(verdicts[i] ?? 'none')).map(groupPlace);
    const withCity = candidates.find((p) => p.city !== null);
    const withProvince = candidates.find((p) => p.province !== null);
    city = withCity?.city ?? null;
    province = withCity?.province ?? withProvince?.province ?? null;
  }

  const relevant = groups.filter((_g, i) => {
    const v = verdicts[i] ?? 'none';
    return v === 'yes' || (canada === 'yes' && v !== 'no');
  });
  let remote: RemoteType = 'unknown';
  if (canada !== 'no') {
    const considered = canada === 'yes' ? relevant : groups;
    if (considered.some((g) => g.remote)) remote = canada === 'yes' ? 'remote_ca' : 'unknown';
    else if (considered.some((g) => g.hybrid)) remote = 'hybrid';
    else if (considered.some((g) => g.onsite)) remote = 'onsite';
    // `Remote US/Canada`, `Remote: USA / Canada / UK`: the remote keyword prefixes the whole list (it
    // opens the first group) and the Canadian group names only the country, so the posting is remote
    // across Canada (B1-A04). `Canada / Remote US` or `Remote (EMEA) / Canada` attach the keyword to
    // another region only, and stay unknown (B1-RA03).
    if (
      remote === 'unknown' &&
      canada === 'yes' &&
      groups[0]?.leadingRemote === true &&
      relevant.length > 0 &&
      relevant.every((g) => !g.hybrid && !g.onsite && g.entities.every((e) => e.kind === 'canada' || e.kind === 'global'))
    ) {
      remote = 'remote_ca';
    }
    if (remote === 'unknown' && !considered.some((g) => g.remote) && hints.workplace) {
      if (hints.workplace === 'remote') remote = canada === 'yes' ? 'remote_ca' : 'unknown';
      else remote = hints.workplace;
    }
  }
  return { canada, city, province, remote };
}

/** Maps source workplace fields (`remote`, `Hybrid`, `OnSite`, `on-site`, `unspecified`) to a hint. */
export function workplaceHint(value: unknown): WorkplaceHint | null {
  if (typeof value !== 'string') return null;
  const w = foldWords(value).replace(/\s+/g, '');
  if (w === 'remote') return 'remote';
  if (w === 'hybrid') return 'hybrid';
  if (w === 'onsite' || w === 'inoffice' || w === 'office') return 'onsite';
  return null;
}

/** Weak workplace hint from a job title: `Developer (Remote)`, `Analyst - Hybrid`. */
export function titleWorkplaceHint(title: string): WorkplaceHint | null {
  const w = foldWords(title);
  if (REMOTE_WORDS.some((p) => hasPhrase(w, p))) return 'remote';
  if (HYBRID_WORDS.some((p) => hasPhrase(w, p))) return 'hybrid';
  return null;
}
