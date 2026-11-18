/**
 * `content.importTex`: master `.tex` → content items + layout template (M1-3 importer), merged into the
 * pool.
 *
 * Merge rules (the master resume is the primary source, SYSTEM_DESIGN §2):
 * - A new id is added.
 * - An existing **unlocked `tex`** item with the same id is updated in place (unchanged → skipped).
 * - A locked item, or an item of another source (manual, GitHub, ...) with the same id, is never
 *   overwritten (skipped, with a warning for the source conflict). Its imported bullets are skipped too.
 * - Earlier `tex` items missing from the new file are kept (nothing is deleted); a warning says how many.
 */
import { constants } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import type { ContentItem, ImportResult } from '../../shared/contracts/content';
import { importTex, type TexImport } from '../resume/importer';
import type { ContentRepo } from './store';

export const MAX_TEX_BYTES = 1024 * 1024;
const MAX_WARNINGS = 200;

export class TexFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TexFileError';
  }
}

/** Reads a regular `.tex` file of at most 1 MiB (no FIFOs, devices or directories). */
export async function readTexFileCapped(filePath: string, maxBytes = MAX_TEX_BYTES): Promise<{ fileName: string; text: string }> {
  if (extname(filePath).toLowerCase() !== '.tex') throw new TexFileError('Only .tex files can be imported');
  let pre;
  try {
    pre = await stat(filePath);
  } catch {
    throw new TexFileError('The file could not be opened');
  }
  if (!pre.isFile()) throw new TexFileError('Only regular files can be imported');
  let handle;
  try {
    handle = await open(filePath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch {
    throw new TexFileError('The file could not be opened');
  }
  try {
    const st = await handle.stat();
    if (!st.isFile()) throw new TexFileError('Only regular files can be imported');
    if (st.size > maxBytes) throw new TexFileError('The file is too large to import (max 1 MB)');
    const buf = Buffer.alloc(maxBytes + 1);
    let total = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buf, total, buf.length - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) throw new TexFileError('The file is too large to import (max 1 MB)');
    }
    const text = new TextDecoder('utf-8', { fatal: false }).decode(buf.subarray(0, total));
    return { fileName: basename(filePath), text };
  } finally {
    await handle.close();
  }
}

function same(a: ContentItem, b: ContentItem): boolean {
  const norm = (i: ContentItem) =>
    JSON.stringify([i.parentId, i.section, i.text, Object.entries(i.fields).sort(([x], [y]) => x.localeCompare(y)), i.source, i.order]);
  return norm(a) === norm(b);
}

export interface TexMergeOutcome {
  upserts: ContentItem[];
  result: ImportResult;
}

/** Pure merge of an import into the existing pool. */
export function mergeTexImport(existing: readonly ContentItem[], incoming: readonly ContentItem[]): TexMergeOutcome {
  const byId = new Map(existing.map((i) => [i.id, i]));
  const warnings: string[] = [];
  const upserts: ContentItem[] = [];
  const skippedParents = new Set<string>();
  let added = 0;
  let updated = 0;
  let skipped = 0;
  const warn = (m: string) => {
    if (warnings.length < MAX_WARNINGS) warnings.push(m);
  };

  // Parents first so the FK holds inside the transaction.
  const ordered = [...incoming].sort((a, b) => (a.parentId === null ? 0 : 1) - (b.parentId === null ? 0 : 1));
  for (const item of ordered) {
    if (item.parentId !== null && skippedParents.has(item.parentId)) {
      skipped++;
      continue;
    }
    const cur = byId.get(item.id);
    if (!cur) {
      upserts.push(item);
      added++;
      continue;
    }
    if (cur.source.kind !== 'tex') {
      skipped++;
      skippedParents.add(item.id);
      warn(`item ${item.id} already exists from another source; it was kept`);
      continue;
    }
    if (cur.locked) {
      skipped++;
      skippedParents.add(item.id);
      continue;
    }
    if (same(cur, item)) {
      skipped++;
      continue;
    }
    // The user's "Always include" choice survives a re-import of the master resume.
    upserts.push({ ...item, pinned: cur.pinned });
    updated++;
  }
  const incomingIds = new Set(incoming.map((i) => i.id));
  const stale = existing.filter((i) => i.source.kind === 'tex' && !incomingIds.has(i.id)).length;
  if (stale > 0) warn(`${stale} item(s) from the previous master resume are not in this file; they were kept (remove them in the content editor if obsolete)`);
  return { upserts, result: { added, updated, skipped, warnings } };
}

/** Imports a master resume into the repo (items + template) in one transaction. */
export function importMasterTex(repo: ContentRepo, text: string, fileName: string): ImportResult {
  const parsed: TexImport = importTex(text, { sourceName: fileName });
  return repo.transaction(() => {
    const { upserts, result } = mergeTexImport(repo.list(), parsed.items);
    if (upserts.length > 0) repo.upsert(upserts);
    repo.setTemplate(parsed.template, fileName);
    const warnings = [...parsed.warnings, ...result.warnings].slice(0, MAX_WARNINGS);
    return { ...result, warnings };
  });
}
