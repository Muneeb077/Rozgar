import { z } from 'zod';

export const CONTENT_SECTIONS = [
  'contact',
  'summary',
  'education',
  'experience',
  'project',
  'skills',
  'award',
] as const;
export const ContentSectionSchema = z.enum(CONTENT_SECTIONS);
export type ContentSection = z.infer<typeof ContentSectionSchema>;

export const SOURCE_REF_KINDS = ['tex', 'github', 'portfolio', 'textfile', 'manual'] as const;
export const SourceRefKindSchema = z.enum(SOURCE_REF_KINDS);
export type SourceRefKind = z.infer<typeof SourceRefKindSchema>;

/** Where a content item came from. The grounding verifier depends on it (SYSTEM_DESIGN §4). */
export const SourceRefSchema = z.object({
  kind: SourceRefKindSchema,
  /** e.g. `.tex` path + line, repo full name, page URL, text-file path, or `user` for manual items. */
  ref: z.string().min(1).max(1000),
});
export type SourceRef = z.infer<typeof SourceRefSchema>;

/** Stable content item id (e.g. `exp-acme-2024`, `exp-acme-2024.b3`). */
export const ContentItemIdSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/, 'invalid content item id');
export type ContentItemId = z.infer<typeof ContentItemIdSchema>;

/** Structured fields of a heading item (role, school, project). Bullets usually leave this empty. */
export const ContentFieldsSchema = z
  .object({
    title: z.string().max(300),
    org: z.string().max(300),
    startDate: z.string().max(50),
    endDate: z.string().max(50),
    location: z.string().max(300),
    url: z.string().max(2048),
  })
  .partial()
  .strict();
export type ContentFields = z.infer<typeof ContentFieldsSchema>;

export const ContentItemSchema = z.object({
  id: ContentItemIdSchema,
  /** Null for top-level items; a bullet points at its experience/project item. */
  parentId: ContentItemIdSchema.nullable(),
  section: ContentSectionSchema,
  text: z.string().max(5000),
  fields: ContentFieldsSchema,
  source: SourceRefSchema,
  /** Locked items are always kept verbatim by the tailoring engine. */
  locked: z.boolean(),
  /**
   * Pinned ("Always include") top-level entries are on every tailored resume: the AI must select them,
   * code adds them back if it doesn't, and one-page trimming never removes them (only their extra
   * bullets, as a last resort). Meaningless on bullets.
   */
  pinned: z.boolean(),
  /** Order within its parent/section in the master resume. */
  order: z.number().int().min(0),
});
export type ContentItem = z.infer<typeof ContentItemSchema>;

/** What the renderer may change on an existing item via `content.update`. Source is never editable. */
export const ContentItemPatchSchema = z
  .object({
    id: ContentItemIdSchema,
    text: z.string().max(5000).optional(),
    fields: ContentFieldsSchema.optional(),
    locked: z.boolean().optional(),
    pinned: z.boolean().optional(),
    order: z.number().int().min(0).optional(),
  })
  .strict();
export type ContentItemPatch = z.infer<typeof ContentItemPatchSchema>;

/**
 * `content.create` input (B0-01): a new item without `id` or `source`. Main assigns a stable id and
 * records the source as `{ kind: 'manual', ref: 'user' }`.
 */
export const ContentItemCreateSchema = z
  .object({
    parentId: ContentItemIdSchema.nullable().default(null),
    section: ContentSectionSchema,
    text: z.string().max(5000).default(''),
    fields: ContentFieldsSchema.default({}),
    locked: z.boolean().default(false),
    pinned: z.boolean().default(false),
    /** Omitted = append after the last sibling. */
    order: z.number().int().min(0).optional(),
  })
  .strict();
export type ContentItemCreate = z.infer<typeof ContentItemCreateSchema>;
export type ContentItemCreateInput = z.input<typeof ContentItemCreateSchema>;

/** Summary returned by `content.importTex` and the `ingest.*` channels. */
export const ImportResultSchema = z.object({
  added: z.number().int().min(0),
  updated: z.number().int().min(0),
  skipped: z.number().int().min(0),
  warnings: z.array(z.string().max(1000)).max(200),
});
export type ImportResult = z.infer<typeof ImportResultSchema>;
