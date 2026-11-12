/**
 * The user's layout as a template with named slots (SYSTEM_DESIGN §2 "LaTeX renderer + compiler").
 *
 * All raw LaTeX in a template comes from the user's own master `.tex` (preamble, section headings,
 * spacing commands, list options). Content never becomes template text: the renderer fills slots with
 * escaped values only. A slot is written `\u0001name\u0002`; the importer strips control characters
 * from the source first, so a slot marker can't come from the file, and the escaper removes them from
 * values, so a value can't forge one.
 */
import { z } from 'zod';
import { ContentSectionSchema } from '../../shared/contracts';

export const SLOT_OPEN = '\u0001';
export const SLOT_CLOSE = '\u0002';
export const slot = (name: SlotName): string => `${SLOT_OPEN}${name}${SLOT_CLOSE}`;

/**
 * Slot names. Header: `name`, `contact`. Block entries: `title`, `dates`, `orgline`, `bullets`,
 * `sublist`. Rows (skills, awards): `label`, `text`. Paragraphs (summary): `text`.
 */
export const SLOT_NAMES = ['name', 'contact', 'title', 'dates', 'orgline', 'bullets', 'sublist', 'label', 'text'] as const;
export type SlotName = (typeof SLOT_NAMES)[number];

const raw = z.string().max(200_000);

/** A list inside an entry: `open` + one line per item (`itemPrefix` text `itemSuffix`) + `close`. */
export const ListTemplateSchema = z.object({
  open: raw,
  itemPrefix: raw,
  itemSuffix: raw,
  close: raw,
});
export type ListTemplate = z.infer<typeof ListTemplateSchema>;

export const EntryTemplateSchema = z.object({
  /** Raw LaTeX of one entry with slots. */
  body: raw,
  /** `\begin{itemize}` … `\end{itemize}` of the entry (the `bullets` slot), if it has one. */
  bullets: ListTemplateSchema.nullable(),
  /**
   * A labelled sub-list such as "Honors & Awards:" followed by one line per award (`sublist` slot).
   * `open` holds the label line.
   */
  sublist: ListTemplateSchema.extend({ kind: z.enum(['award', 'detail']) }).nullable(),
  /** Between start and end date, e.g. ` -- `. */
  dateSeparator: raw,
  /** For rows: how the label is printed, with a `title` slot (e.g. `\textbf{<title>:} `). */
  labelFormat: raw.nullable(),
});
export type EntryTemplate = z.infer<typeof EntryTemplateSchema>;

export const SECTION_LAYOUTS = ['block', 'row', 'paragraph'] as const;
export type SectionLayout = (typeof SECTION_LAYOUTS)[number];

export const ContentSectionTemplateSchema = z.object({
  kind: z.literal('content'),
  section: ContentSectionSchema,
  /** Heading as plain text, e.g. `WORK EXPERIENCE` (what the ATS checker looks for). */
  heading: z.string().max(300),
  /** The heading line as written, e.g. `\section*{WORK EXPERIENCE}` plus a newline. */
  headingRaw: raw,
  layout: z.enum(SECTION_LAYOUTS),
  /** Raw LaTeX before the first entry and after the last one. */
  prefix: raw,
  suffix: raw,
  /** Template for the first entry, and for every later one (which carries the spacing between entries). */
  first: EntryTemplateSchema,
  next: EntryTemplateSchema,
});
export type ContentSectionTemplate = z.infer<typeof ContentSectionTemplateSchema>;

/** A section the importer could not map to content; reproduced verbatim (reported as a warning). */
export const StaticSectionTemplateSchema = z.object({
  kind: z.literal('static'),
  heading: z.string().max(300),
  raw,
});
export type StaticSectionTemplate = z.infer<typeof StaticSectionTemplateSchema>;

export const TemplateSectionSchema = z.discriminatedUnion('kind', [
  ContentSectionTemplateSchema,
  StaticSectionTemplateSchema,
]);
export type TemplateSection = z.infer<typeof TemplateSectionSchema>;

export const ResumeTemplateSchema = z.object({
  version: z.literal(1),
  /** Everything up to and including the `\begin{document}` line, verbatim. */
  preamble: raw,
  /** The title block with `name` and `contact` slots. */
  header: raw,
  /** Between contact entries, e.g. ` \ $|$ \ `. */
  contactSeparator: raw,
  sections: z.array(TemplateSectionSchema).max(30),
  /** `\end{document}` and anything after it. */
  closing: raw,
});
export type ResumeTemplate = z.infer<typeof ResumeTemplateSchema>;

/**
 * Fills `\u0001slot\u0002` markers in one pass. Inserted values are not scanned again, and unknown
 * or missing slots become empty.
 */
export function fillSlots(body: string, values: Partial<Record<SlotName, string>>): string {
  // eslint-disable-next-line no-control-regex -- slot markers are control characters by design
  return body.replace(/\u0001([a-z]+)\u0002/g, (_m, name: string) => values[name as SlotName] ?? '');
}
