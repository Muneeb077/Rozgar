/**
 * Merges supplementary candidates (GitHub, portfolio, text file) into the content pool
 * (SYSTEM_DESIGN §2 "Content pool"; Q16: the resume is the primary source).
 *
 * Rules:
 * - Never overwrites a `tex` or `manual` item, a locked item, or an item from a different source.
 * - An incoming item matching such an item (same id, or near-identical text in the same section) is
 *   skipped as a duplicate; its children are skipped with it.
 * - An incoming item matching an unlocked item of the same source is an **update** of that item: it
 *   keeps the existing id and order, so re-imports never duplicate. Unchanged items count as skipped.
 * - New items are appended after the last sibling of their section/parent.
 *
 * Pure: returns the items to upsert plus the contract `ImportResult`; storage is the caller's job.
 */
import type { ContentItem, ContentItemId, ImportResult, SourceRefKind } from '../../shared/contracts/content';
import { foldWords } from '../pipeline/text';
import { Warnings } from './sanitize';

export interface MergeOptions {
  /** Token-set Dice similarity at or above which two texts are the same item. Default 0.85. */
  threshold?: number;
}

export interface MergeOutcome {
  /** Items to insert or replace, parents before children. */
  upserts: ContentItem[];
  result: ImportResult;
}

/** Candidate items produced by an ingestor, before merging. */
export interface IngestCandidates {
  source: Extract<SourceRefKind, 'github' | 'portfolio' | 'textfile'>;
  items: ContentItem[];
  warnings: string[];
}

const DEFAULT_THRESHOLD = 0.85;

function isProtected(item: ContentItem): boolean {
  return item.locked || item.source.kind === 'tex' || item.source.kind === 'manual';
}

const tokenCache = new Map<string, Set<string>>();

function tokens(text: string): Set<string> {
  const hit = tokenCache.get(text);
  if (hit) return hit;
  const set = new Set(foldWords(text).split(' ').filter((t) => t.length > 0));
  // Bounded: the cache only serves one merge's worth of texts.
  if (tokenCache.size > 5000) tokenCache.clear();
  tokenCache.set(text, set);
  return set;
}

/** Dice coefficient over word sets: 2|A∩B| / (|A|+|B|). */
export function similarity(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let common = 0;
  for (const t of ta) if (tb.has(t)) common += 1;
  return (2 * common) / (ta.size + tb.size);
}

function sameItem(a: ContentItem, b: ContentItem, threshold: number): boolean {
  const ta = foldWords(a.fields.title ?? '');
  const tb = foldWords(b.fields.title ?? '');
  if (ta !== '' && tb !== '') {
    if (ta === tb) return true;
    // Different non-empty titles: only a near-identical body makes them the same item.
    return a.text.length >= 40 && similarity(a.text, b.text) >= Math.max(threshold, 0.95);
  }
  if (a.text.trim() === '' || b.text.trim() === '') return false;
  return similarity(a.text, b.text) >= threshold;
}

function canonical(item: ContentItem): string {
  const fields = Object.fromEntries(Object.entries(item.fields).sort(([x], [y]) => x.localeCompare(y)));
  return JSON.stringify([item.section, item.parentId, item.text, fields, item.source.kind, item.source.ref]);
}

const groupKey = (section: string, parentId: string | null) => `${section}\u0000${parentId ?? ''}`;

export function mergeSupplementary(
  existing: readonly ContentItem[],
  incoming: readonly ContentItem[],
  options: MergeOptions = {},
): MergeOutcome {
  const threshold = options.threshold ?? DEFAULT_THRESHOLD;
  const warnings = new Warnings();
  const pool = new Map<ContentItemId, ContentItem>(existing.map((i) => [i.id, i]));
  const nextOrder = new Map<string, number>();
  for (const i of existing) {
    const k = groupKey(i.section, i.parentId);
    nextOrder.set(k, Math.max(nextOrder.get(k) ?? 0, i.order + 1));
  }
  /** incoming id -> pool id it landed on, or null when skipped as a duplicate of a protected item. */
  const idMap = new Map<ContentItemId, ContentItemId | null>();
  const touched = new Set<ContentItemId>();
  const upserts = new Map<ContentItemId, ContentItem>();
  let added = 0;
  let updated = 0;
  let skipped = 0;

  // Parents first, so children can be re-pointed at the id their parent landed on.
  const ordered = [...incoming.filter((i) => i.parentId === null), ...incoming.filter((i) => i.parentId !== null)];

  for (const raw of ordered) {
    let parentId: ContentItemId | null = null;
    if (raw.parentId !== null) {
      const mapped = idMap.has(raw.parentId) ? idMap.get(raw.parentId)! : pool.has(raw.parentId) ? raw.parentId : undefined;
      if (mapped === undefined) {
        warnings.add(`Skipped an item whose parent is missing (${raw.id})`);
        skipped += 1;
        idMap.set(raw.id, null);
        continue;
      }
      if (mapped === null) {
        skipped += 1;
        idMap.set(raw.id, null);
        continue;
      }
      parentId = mapped;
    }
    const item: ContentItem = { ...raw, parentId };

    const byId = pool.get(item.id);
    const target =
      byId ??
      [...pool.values()].find(
        (p) => p.section === item.section && p.parentId === item.parentId && sameItem(p, item, threshold),
      );

    if (target === undefined) {
      const k = groupKey(item.section, item.parentId);
      const order = nextOrder.get(k) ?? 0;
      nextOrder.set(k, order + 1);
      const added_ = { ...item, order, locked: false, pinned: false };
      pool.set(added_.id, added_);
      upserts.set(added_.id, added_);
      touched.add(added_.id);
      idMap.set(raw.id, added_.id);
      added += 1;
      continue;
    }

    if (touched.has(target.id)) {
      // Two candidates from this import describe the same thing: keep the first.
      skipped += 1;
      idMap.set(raw.id, target.id);
      continue;
    }
    touched.add(target.id);

    if (target.source.kind !== item.source.kind) {
      // The resume (or the user, or another source) already has this item: never overwrite it.
      skipped += 1;
      idMap.set(raw.id, null);
      continue;
    }
    if (isProtected(target)) {
      // The user locked our earlier import: keep it verbatim, but its children may still update.
      skipped += 1;
      idMap.set(raw.id, target.id);
      continue;
    }
    const next: ContentItem = { ...item, id: target.id, order: target.order, locked: target.locked, pinned: target.pinned };
    idMap.set(raw.id, target.id);
    if (canonical(next) === canonical(target)) {
      skipped += 1;
      continue;
    }
    pool.set(next.id, next);
    upserts.set(next.id, next);
    updated += 1;
  }

  return { upserts: [...upserts.values()], result: { added, updated, skipped, warnings: warnings.list() } };
}

/** Merges candidates and folds the ingestor's warnings into the result. */
export function mergeCandidates(
  existing: readonly ContentItem[],
  candidates: IngestCandidates,
  options: MergeOptions = {},
): MergeOutcome {
  const outcome = mergeSupplementary(existing, candidates.items, options);
  const warnings = new Warnings();
  warnings.addAll(candidates.warnings);
  warnings.addAll(outcome.result.warnings);
  return { upserts: outcome.upserts, result: { ...outcome.result, warnings: warnings.list() } };
}
