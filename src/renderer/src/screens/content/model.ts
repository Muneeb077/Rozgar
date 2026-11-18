/**
 * Content pool view model (pure): tabs, grouping, source labels, the editable fields per section and
 * the validation that mirrors `ContentItemPatchSchema` / `ContentItemCreateSchema` (types only: the
 * renderer never imports zod).
 */
import type { ContentFields, ContentItem, ContentSection, SourceRefKind } from '../../../../shared/contracts';

export type PoolTab = 'experience' | 'project' | 'education' | 'skills' | 'summary' | 'contact';

export const TAB_LABELS: Record<PoolTab, string> = {
  experience: 'Experience',
  project: 'Projects',
  education: 'Education',
  skills: 'Skills',
  summary: 'Summary',
  contact: 'Contact',
};

/** Which tab a top-level item of a section belongs to (awards sit with education). */
export const SECTION_TAB: Record<ContentSection, PoolTab> = {
  contact: 'contact',
  summary: 'summary',
  education: 'education',
  experience: 'experience',
  project: 'project',
  skills: 'skills',
  award: 'education',
};

/** The section a new top-level item gets from the "Add" button of a tab. */
export const TAB_NEW: Record<PoolTab, { section: ContentSection; label: string }> = {
  experience: { section: 'experience', label: 'Add role' },
  project: { section: 'project', label: 'Add project' },
  education: { section: 'education', label: 'Add education' },
  skills: { section: 'skills', label: 'Add skill group' },
  summary: { section: 'summary', label: 'Add summary' },
  contact: { section: 'contact', label: 'Add contact line' },
};

export const SOURCE_KIND_LABELS: Record<SourceRefKind, string> = {
  tex: 'Master resume',
  github: 'GitHub',
  portfolio: 'Portfolio',
  textfile: 'Text file',
  manual: 'Added by you',
};

/** Supplementary imports: text from outside the user's own resume (SECURITY §4: untrusted input). */
export const UNTRUSTED_KINDS: ReadonlySet<SourceRefKind> = new Set<SourceRefKind>(['github', 'portfolio', 'textfile']);
export const isUntrusted = (item: Pick<ContentItem, 'source'>) => UNTRUSTED_KINDS.has(item.source.kind);

/** Headings with bullets may get new bullets. */
export const BULLET_PARENTS: ReadonlySet<ContentSection> = new Set<ContentSection>(['experience', 'project', 'education']);

export interface PoolEntry {
  item: ContentItem;
  bullets: ContentItem[];
}

const byOrder = (a: ContentItem, b: ContentItem) => a.order - b.order || a.id.localeCompare(b.id);

/**
 * Top-level items of `tab` with their bullets, in resume order. With a source filter an entry shows
 * when the heading or one of its bullets matches. `query` matches any text or field (case-insensitive).
 */
export function entriesFor(items: readonly ContentItem[], tab: PoolTab, source: SourceRefKind | 'all' = 'all', query = ''): PoolEntry[] {
  const children = new Map<string, ContentItem[]>();
  for (const i of items) {
    if (i.parentId === null) continue;
    const list = children.get(i.parentId) ?? [];
    list.push(i);
    children.set(i.parentId, list);
  }
  const q = query.trim().toLowerCase();
  const hit = (i: ContentItem) => q === '' || [i.text, ...Object.values(i.fields)].some((v) => (v ?? '').toLowerCase().includes(q));
  const ofSource = (i: ContentItem) => source === 'all' || i.source.kind === source;
  return items
    .filter((i) => i.parentId === null && SECTION_TAB[i.section] === tab)
    .sort((a, b) => (a.section === b.section ? 0 : a.section === 'award' ? 1 : b.section === 'award' ? -1 : 0) || byOrder(a, b))
    .map((item) => ({ item, bullets: (children.get(item.id) ?? []).sort(byOrder) }))
    .filter((e) => [e.item, ...e.bullets].some((i) => ofSource(i) && hit(i)));
}

/** Number of top-level entries per tab (badge on the tab). */
export function tabCounts(items: readonly ContentItem[], source: SourceRefKind | 'all' = 'all', query = ''): Record<PoolTab, number> {
  const out = {} as Record<PoolTab, number>;
  for (const tab of Object.keys(TAB_LABELS) as PoolTab[]) out[tab] = entriesFor(items, tab, source, query).length;
  return out;
}

/** The tab holding most items of `kind` (to show what an import found). */
export function bestTabFor(items: readonly ContentItem[], kind: SourceRefKind): PoolTab | null {
  const counts = tabCounts(items, kind);
  let best: PoolTab | null = null;
  for (const tab of Object.keys(counts) as PoolTab[]) if (counts[tab] > 0 && (best === null || counts[tab] > counts[best])) best = tab;
  return best;
}

/** One-line label of an item for buttons and dialogs ("Software Developer, Lighthouse Data Systems"). */
export function itemLabel(item: ContentItem, max = 60): string {
  const f = item.fields;
  const base = item.parentId === null ? [f.title, f.org].filter((v) => v && v.trim() !== '').join(', ') : '';
  const text = (base || item.text || f.url || item.id).replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** "Mar 2024 – Present", or whichever end is known. */
export function dateRange(f: ContentFields): string {
  const start = f.startDate?.trim() ?? '';
  const end = f.endDate?.trim() ?? '';
  if (start && end) return `${start} – ${end}`;
  return start || end;
}

/**
 * `**bold**` runs of resume text as segments. Rendered as React text (and `<strong>` elements built
 * by React), never parsed as markup.
 */
export function boldSegments(text: string): { text: string; bold: boolean }[] {
  const out: { text: string; bold: boolean }[] = [];
  const re = /\*\*(.+?)\*\*/gs;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), bold: false });
    out.push({ text: m[1] ?? '', bold: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), bold: false });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Editing
// ---------------------------------------------------------------------------------------------

export type EditKey = 'text' | keyof ContentFields;

export interface FieldSpec {
  key: EditKey;
  label: string;
  multiline?: boolean;
  hint?: string;
  /** Half-width in the editor grid. */
  half?: boolean;
}

/** Limits from `ContentItemSchema` / `ContentFieldsSchema`. */
export const LIMITS: Record<EditKey, number> = {
  text: 5000,
  title: 300,
  org: 300,
  startDate: 50,
  endDate: 50,
  location: 300,
  url: 2048,
};

const DATES: FieldSpec[] = [
  { key: 'startDate', label: 'Start', half: true, hint: 'As on your resume, e.g. Mar 2024' },
  { key: 'endDate', label: 'End', half: true, hint: 'e.g. Present' },
];

/** The fields shown when editing a top-level item of a section. */
export const HEADING_FIELDS: Record<ContentSection, FieldSpec[]> = {
  experience: [
    { key: 'title', label: 'Role', half: true },
    { key: 'org', label: 'Employer', half: true },
    { key: 'location', label: 'Location', half: true },
    { key: 'url', label: 'Link', half: true },
    ...DATES,
    { key: 'text', label: 'Description', multiline: true, hint: 'Optional. Bullets go below the role.' },
  ],
  project: [
    { key: 'title', label: 'Project name', half: true },
    { key: 'url', label: 'Link', half: true },
    ...DATES,
    { key: 'text', label: 'Description', multiline: true, hint: 'Optional. Bullets go below the project.' },
  ],
  education: [
    { key: 'title', label: 'Degree or program', half: true },
    { key: 'org', label: 'School', half: true },
    { key: 'location', label: 'Location', half: true },
    { key: 'url', label: 'Link', half: true },
    ...DATES,
    { key: 'text', label: 'Details', multiline: true, hint: 'e.g. GPA or honours. Wrap words in **double stars** for bold.' },
  ],
  skills: [
    { key: 'title', label: 'Group name', hint: 'e.g. Backend' },
    { key: 'text', label: 'Skills', multiline: true, hint: 'Comma-separated, spelled the way you want them on the resume.' },
  ],
  summary: [{ key: 'text', label: 'Summary', multiline: true }],
  award: [
    { key: 'text', label: 'Award', multiline: true },
    ...DATES,
  ],
  contact: [
    { key: 'title', label: 'Name or label', half: true },
    { key: 'text', label: 'Shown as', half: true },
    { key: 'url', label: 'Link', half: true },
    { key: 'location', label: 'Location', half: true },
  ],
};

export const BULLET_FIELDS: FieldSpec[] = [
  { key: 'text', label: 'Bullet', multiline: true, hint: 'One achievement. Wrap words in **double stars** for bold.' },
];

export const fieldsFor = (section: ContentSection, isBullet: boolean): FieldSpec[] =>
  isBullet ? (section === 'award' ? [{ key: 'text', label: 'Award', multiline: true }] : BULLET_FIELDS) : HEADING_FIELDS[section];

export type Draft = Record<EditKey, string>;

export function draftOf(item: Pick<ContentItem, 'text' | 'fields'> | null): Draft {
  const f = item?.fields ?? {};
  return {
    text: item?.text ?? '',
    title: f.title ?? '',
    org: f.org ?? '',
    startDate: f.startDate ?? '',
    endDate: f.endDate ?? '',
    location: f.location ?? '',
    url: f.url ?? '',
  };
}

export const sameDraft = (a: Draft, b: Draft) => (Object.keys(LIMITS) as EditKey[]).every((k) => a[k] === b[k]);

/** Field errors (empty when valid). Mirrors the contract limits; an item needs some content. */
export function validateDraft(draft: Draft, specs: readonly FieldSpec[]): Partial<Record<EditKey, string>> {
  const errors: Partial<Record<EditKey, string>> = {};
  for (const s of specs) {
    const v = draft[s.key];
    if (v.length > LIMITS[s.key]) errors[s.key] = `${s.label} can be at most ${LIMITS[s.key].toLocaleString('en-CA')} characters.`;
  }
  const first = specs[0];
  if (first && specs.every((s) => draft[s.key].trim() === '')) errors[first.key] = `Write something in ${first.label.toLowerCase()} before saving.`;
  return errors;
}

/** Text + fields to store: shown keys only, trimmed; empty fields are left out. */
export function draftToValues(draft: Draft, specs: readonly FieldSpec[], base: ContentFields = {}, baseText = ''): { text: string; fields: ContentFields } {
  const fields: ContentFields = { ...base };
  let text = '';
  for (const s of specs) {
    const v = draft[s.key].trim();
    if (s.key === 'text') text = v;
    else if (v === '') delete fields[s.key];
    else fields[s.key] = v;
  }
  // Keys hidden for this section keep their stored value (`base`); text is always part of the form.
  return { text: specs.some((s) => s.key === 'text') ? text : baseText, fields };
}

/** Maps IPC issue paths (`text`, `fields.title`) to editor keys. */
export function issueKey(path: string): EditKey | null {
  const key = path.replace(/^fields\./, '');
  return key in LIMITS ? (key as EditKey) : null;
}
