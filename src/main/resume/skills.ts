import type { ContentItem } from '../../shared/contracts/content';
import { stripMarkup } from './latex-escape';

/** Splits a skills line (`React, Node.js (Express, Koa), SQL`) on top-level commas and semicolons. */
export function splitSkills(text: string): string[] {
  const plain = stripMarkup(text);
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of plain) {
    if (ch === '(' || ch === '[') depth++;
    else if ((ch === ')' || ch === ']') && depth > 0) depth--;
    if ((ch === ',' || ch === ';') && depth === 0) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((s) => s.replace(/\s+/g, ' ').trim()).filter((s) => s !== '');
}

/** Top-level skills items (one per group, e.g. "Frontend") in master-resume order. */
export function skillGroups(pool: readonly ContentItem[]): ContentItem[] {
  return pool.filter((i) => i.section === 'skills' && i.parentId === null).sort((a, b) => a.order - b.order);
}

/**
 * Every skill in the pool, verbatim and de-duplicated, in master order. `TailoredResume.skills`
 * entries must come from this list.
 */
export function poolSkills(pool: readonly ContentItem[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const group of skillGroups(pool)) {
    for (const skill of splitSkills(group.text)) {
      if (!seen.has(skill)) {
        seen.add(skill);
        out.push(skill);
      }
    }
  }
  return out;
}
