/**
 * Content pool + master template persistence (SYSTEM_DESIGN §2 "Content pool", §4 CONTENT_ITEM).
 *
 * - Upserts use `INSERT … ON CONFLICT DO UPDATE` (never `INSERT OR REPLACE`, which would delete the
 *   row and cascade-delete its bullets), parents before children, in one transaction.
 * - The source of an item is never changed by `update` (the grounding verifier depends on it).
 * - `remove` deletes a heading together with its bullets (FK `ON DELETE CASCADE`).
 * - The master layout is one `resume_template` row, validated with `ResumeTemplateSchema` on read.
 *
 * Implements the ingestion `ContentStore` (`list` + `upsert`).
 */
import { asc, eq, sql } from 'drizzle-orm';
import {
  ContentItemSchema,
  type ContentItem,
  type ContentItemCreate,
  type ContentItemPatch,
} from '../../shared/contracts/content';
import type { RozgarOrm } from '../db/client';
import { contentItem, resumeTemplate } from '../db/schema';
import { ResumeTemplateSchema, type ResumeTemplate } from '../resume/template';

const nowIso = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

export class ContentStoreError extends Error {
  constructor(
    readonly code: 'not_found' | 'invalid',
    message: string,
  ) {
    super(message);
    this.name = 'ContentStoreError';
  }
}

export interface StoredTemplate {
  template: ResumeTemplate;
  sourceName: string;
  importedAt: string;
}

export interface ContentRepo {
  /** Every item: section, then parent, then order (stable). */
  list(): ContentItem[];
  get(id: string): ContentItem | null;
  /** Insert or update by id (parents first), in one transaction. */
  upsert(items: readonly ContentItem[]): void;
  /** `content.create`: a manual item with a fresh id. */
  create(input: ContentItemCreate): ContentItem;
  /** `content.update`: text/fields/locked/pinned/order only. */
  update(patch: ContentItemPatch): ContentItem;
  /** `content.remove`: false when the item does not exist. Bullets go with their heading. */
  remove(id: string): boolean;
  getTemplate(): StoredTemplate | null;
  setTemplate(template: ResumeTemplate, sourceName: string): void;
  /** Runs `fn` in one transaction. */
  transaction<T>(fn: () => T): T;
}

type Row = typeof contentItem.$inferSelect;

function toItem(r: Row): ContentItem {
  return {
    id: r.id,
    parentId: r.parentId,
    section: r.section,
    text: r.text,
    fields: r.fields,
    source: { kind: r.sourceKind, ref: r.sourceRef },
    locked: r.locked,
    pinned: r.pinned,
    order: r.order,
  };
}

function toRow(i: ContentItem) {
  return {
    id: i.id,
    parentId: i.parentId,
    section: i.section,
    text: i.text,
    fields: i.fields,
    sourceKind: i.source.kind,
    sourceRef: i.source.ref,
    locked: i.locked,
    pinned: i.pinned,
    order: i.order,
  };
}

const SECTION_SLUG: Record<ContentItem['section'], string> = {
  contact: 'contact',
  summary: 'sum',
  education: 'edu',
  experience: 'exp',
  project: 'proj',
  skills: 'skills',
  award: 'award',
};

export function createContentRepo(orm: RozgarOrm): ContentRepo {
  const all = (): ContentItem[] =>
    orm.select().from(contentItem).orderBy(asc(contentItem.section), asc(contentItem.order), asc(contentItem.id)).all().map(toItem);

  const get = (id: string): ContentItem | null => {
    const r = orm.select().from(contentItem).where(eq(contentItem.id, id)).get();
    return r ? toItem(r) : null;
  };

  const transaction = <T>(fn: () => T): T => orm.transaction(() => fn());

  const writeOne = (item: ContentItem): void => {
    const row = toRow(ContentItemSchema.parse(item));
    const { id: _id, ...set } = row;
    orm
      .insert(contentItem)
      .values(row)
      .onConflictDoUpdate({ target: contentItem.id, set: { ...set, updatedAt: nowIso } })
      .run();
  };

  const nextOrder = (parentId: string | null, section: ContentItem['section']): number => {
    const siblings = all().filter((i) => i.parentId === parentId && (parentId !== null || i.section === section));
    return siblings.reduce((m, i) => Math.max(m, i.order + 1), 0);
  };

  const freshId = (input: ContentItemCreate): string => {
    const base = input.parentId ? `${input.parentId}.m` : `man-${SECTION_SLUG[input.section]}-`;
    for (let n = 1; n < 100_000; n++) {
      const id = `${base}${n}`;
      if (id.length <= 200 && !get(id)) return id;
    }
    throw new ContentStoreError('invalid', 'No free item id');
  };

  return {
    list: all,
    get,
    transaction,
    upsert(items) {
      transaction(() => {
        for (const i of items) writeOne(i);
      });
    },
    create(input) {
      return transaction(() => {
        if (input.parentId !== null) {
          const parent = get(input.parentId);
          if (!parent) throw new ContentStoreError('not_found', 'The parent item does not exist');
          if (parent.parentId !== null) throw new ContentStoreError('invalid', 'A bullet cannot have bullets');
          if (input.pinned) throw new ContentStoreError('invalid', 'Only a whole entry can be set to always include');
        }
        const item: ContentItem = {
          id: freshId(input),
          parentId: input.parentId,
          section: input.section,
          text: input.text,
          fields: input.fields,
          source: { kind: 'manual', ref: 'user' },
          locked: input.locked,
          pinned: input.pinned,
          order: input.order ?? nextOrder(input.parentId, input.section),
        };
        writeOne(item);
        return item;
      });
    },
    update(patch) {
      return transaction(() => {
        const current = get(patch.id);
        if (!current) throw new ContentStoreError('not_found', 'The content item does not exist');
        if (patch.pinned && current.parentId !== null) throw new ContentStoreError('invalid', 'Only a whole entry can be set to always include');
        const next: ContentItem = {
          ...current,
          ...(patch.text !== undefined ? { text: patch.text } : {}),
          ...(patch.fields !== undefined ? { fields: patch.fields } : {}),
          ...(patch.locked !== undefined ? { locked: patch.locked } : {}),
          ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
          ...(patch.order !== undefined ? { order: patch.order } : {}),
        };
        writeOne(next);
        return next;
      });
    },
    remove(id) {
      const res = orm.delete(contentItem).where(eq(contentItem.id, id)).run();
      return res.changes > 0;
    },
    getTemplate() {
      const r = orm.select().from(resumeTemplate).where(eq(resumeTemplate.id, 1)).get();
      if (!r) return null;
      const parsed = ResumeTemplateSchema.safeParse(r.template);
      if (!parsed.success) return null;
      return { template: parsed.data, sourceName: r.sourceName, importedAt: r.importedAt };
    },
    setTemplate(template, sourceName) {
      const value = ResumeTemplateSchema.parse(template);
      orm
        .insert(resumeTemplate)
        .values({ id: 1, template: value, sourceName })
        .onConflictDoUpdate({ target: resumeTemplate.id, set: { template: value, sourceName, importedAt: nowIso } })
        .run();
    },
  };
}
