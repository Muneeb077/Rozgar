/**
 * Renderer (SYSTEM_DESIGN §2 "LaTeX renderer"): template + content pool + selection → `.tex`.
 *
 * The only raw LaTeX in the output is the user's own template and a few fixed commands written here
 * (`\textbf`, `\href`, `\hfill`). Every value from the pool or the selection goes through
 * `escapeLatex` / `renderInline` / `latexUrl`.
 */
import type { ContentItem, ContentSection } from '../../shared/contracts/content';
import type { TailoredResume, TailoredSection } from '../../shared/contracts/tailoring';
import { escapeLatex, latexUrl, renderInline, stripMarkup, type EscapeWarn } from './latex-escape';
import { skillGroups, splitSkills } from './skills';
import {
  fillSlots,
  type ContentSectionTemplate,
  type EntryTemplate,
  type ListTemplate,
  type ResumeTemplate,
} from './template';

/** What to render: ordered sections of item ids + bullets, and the chosen skills (`TailoredResume` minus `jobId`). */
export type ResumeSelection = Pick<TailoredResume, 'sections' | 'skills'>;

/** What the ATS checker should find in the compiled PDF. */
export interface AtsExpectations {
  /** Section headings in rendered order. */
  headings: string[];
  /** Skills that were rendered (each must appear verbatim). */
  skills: string[];
  contact: { name?: string; email?: string; phone?: string; location?: string };
}

export interface RenderResult {
  tex: string;
  warnings: string[];
  expectations: AtsExpectations;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^[+\d\s().-]+$/;

function byOrder(a: ContentItem, b: ContentItem): number {
  return a.order - b.order;
}

/** Selection of every item in master order: the identity tailoring (used for the round trip). */
export function selectAll(template: ResumeTemplate, pool: readonly ContentItem[]): ResumeSelection {
  const sections: TailoredSection[] = [];
  for (const t of template.sections) {
    if (t.kind !== 'content' || t.section === 'contact') continue;
    const tops = pool.filter((i) => i.section === t.section && i.parentId === null).sort(byOrder);
    sections.push({
      section: t.section,
      items: tops.map((top) => ({
        itemId: top.id,
        bullets: pool
          .filter((c) => c.parentId === top.id)
          .sort((a, b) => (a.section === b.section ? a.order - b.order : a.section === 'award' ? 1 : -1))
          .filter((c) => c.text.trim() !== '')
          .map((c) => ({ text: c.text, sourceItemId: c.id })),
      })),
    });
  }
  const skills: string[] = [];
  for (const g of skillGroups(pool)) for (const s of splitSkills(g.text)) if (!skills.includes(s)) skills.push(s);
  return { sections, skills };
}

function renderList(list: ListTemplate, lines: string[]): string {
  if (lines.length === 0) return '';
  return list.open + lines.map((l) => `${list.itemPrefix}${l}${list.itemSuffix}\n`).join('') + list.close;
}

function renderDates(item: ContentItem, entry: EntryTemplate, warn: EscapeWarn): string {
  const start = item.fields.startDate ?? '';
  const end = item.fields.endDate ?? '';
  if (start && end) return `${escapeLatex(start, warn)}${entry.dateSeparator}${escapeLatex(end, warn)}`;
  return escapeLatex(start || end, warn);
}

function renderTitle(item: ContentItem, warn: EscapeWarn): string {
  const title = escapeLatex(stripMarkup(item.fields.title ?? item.text), warn);
  const url = item.fields.url ? latexUrl(item.fields.url) : null;
  return url ? `\\href{${url}}{${title}}` : title;
}

function renderOrgLine(item: ContentItem, warn: EscapeWarn): string {
  const org = item.fields.org ?? '';
  const location = item.fields.location ?? '';
  let out = escapeLatex(org, warn);
  if (location) out += org ? `, ${escapeLatex(location, warn)}` : escapeLatex(location, warn);
  if (item.text.trim() !== '') out += ` \\hfill ${renderInline(item.text, warn)}`;
  return out;
}

interface Ctx {
  pool: Map<string, ContentItem>;
  warnings: string[];
  warn: EscapeWarn;
}

function renderBlockSection(t: ContentSectionTemplate, sel: TailoredSection, ctx: Ctx): string[] {
  const out: string[] = [];
  for (const chosen of sel.items) {
    const item = ctx.pool.get(chosen.itemId);
    if (!item || item.parentId !== null) {
      ctx.warnings.push(`item ${chosen.itemId} is not a heading item in the content pool; skipped`);
      continue;
    }
    const entry = out.length === 0 ? t.first : t.next;
    const bulletLines: string[] = [];
    const sublistLines: string[] = [];
    for (const b of chosen.bullets) {
      const source = ctx.pool.get(b.sourceItemId);
      if (!source) {
        ctx.warnings.push(`bullet source ${b.sourceItemId} is not in the content pool; skipped`);
        continue;
      }
      const line = renderInline(b.text, ctx.warn);
      if (line.trim() === '') continue;
      // Awards (and the lines of a non-award sub-list, ids `<entry>.a<n>`) go to the sub-list.
      const toSublist =
        entry.sublist !== null &&
        (source.section === 'award' || entry.bullets === null || source.id.startsWith(`${item.id}.a`));
      if (toSublist) sublistLines.push(line);
      else if (entry.bullets !== null) bulletLines.push(line);
      else ctx.warnings.push(`entry ${item.id} has no place for bullets in this layout; bullet dropped`);
    }
    out.push(
      fillSlots(entry.body, {
        title: renderTitle(item, ctx.warn),
        dates: renderDates(item, entry, ctx.warn),
        orgline: renderOrgLine(item, ctx.warn),
        bullets: entry.bullets ? renderList(entry.bullets, bulletLines) : '',
        sublist: entry.sublist ? renderList(entry.sublist, sublistLines) : '',
      }),
    );
  }
  return out;
}

function renderRow(entry: EntryTemplate, label: string, text: string, ctx: Ctx): string {
  const labelTex =
    entry.labelFormat !== null && label !== '' ? fillSlots(entry.labelFormat, { title: escapeLatex(label, ctx.warn) }) : '';
  return fillSlots(entry.body, { label: labelTex, text });
}

function renderSkillsSection(
  t: ContentSectionTemplate,
  sel: TailoredSection | undefined,
  skills: readonly string[],
  ctx: Ctx,
  rendered: string[],
): string[] {
  const groups = skillGroups([...ctx.pool.values()]);
  // Group order: as listed in the selection's skills section, then the rest in master order.
  const ordered: ContentItem[] = [];
  for (const chosen of sel?.items ?? []) {
    const g = ctx.pool.get(chosen.itemId);
    if (g && g.section === 'skills' && g.parentId === null && !ordered.includes(g)) ordered.push(g);
  }
  for (const g of groups) if (!ordered.includes(g)) ordered.push(g);

  const placed = new Set<string>();
  const rows: string[] = [];
  for (const g of ordered) {
    const own = new Set(splitSkills(g.text));
    const chosen = skills.filter((s) => own.has(s) && !placed.has(s));
    if (chosen.length === 0) continue;
    chosen.forEach((s) => placed.add(s));
    rendered.push(...chosen);
    const entry = rows.length === 0 ? t.first : t.next;
    rows.push(renderRow(entry, g.fields.title ?? '', chosen.map((s) => escapeLatex(s, ctx.warn)).join(', '), ctx));
  }
  for (const s of skills) {
    if (!placed.has(s)) ctx.warnings.push(`skill "${s}" is not in the content pool; skipped`);
  }
  return rows;
}

function renderRowSection(t: ContentSectionTemplate, sel: TailoredSection, ctx: Ctx): string[] {
  const out: string[] = [];
  for (const chosen of sel.items) {
    const item = ctx.pool.get(chosen.itemId);
    if (!item || item.section !== t.section) {
      ctx.warnings.push(`item ${chosen.itemId} is not a ${t.section} item in the content pool; skipped`);
      continue;
    }
    const text = chosen.bullets[0]?.text ?? item.text;
    if (text.trim() === '') continue;
    out.push(renderRow(out.length === 0 ? t.first : t.next, '', renderInline(text, ctx.warn), ctx));
  }
  return out;
}

function renderParagraphSection(t: ContentSectionTemplate, sel: TailoredSection, ctx: Ctx): string[] {
  const texts: string[] = [];
  for (const chosen of sel.items) {
    const item = ctx.pool.get(chosen.itemId);
    if (!item) {
      ctx.warnings.push(`item ${chosen.itemId} is not in the content pool; skipped`);
      continue;
    }
    const text = chosen.bullets.length > 0 ? chosen.bullets.map((b) => b.text).join(' ') : item.text;
    if (text.trim() !== '') texts.push(renderInline(text, ctx.warn));
  }
  return texts.length === 0 ? [] : [fillSlots(t.first.body, { text: texts.join(' ') })];
}

/** Contact entries, in master order. */
function contactParts(pool: readonly ContentItem[]): { name: ContentItem | undefined; entries: ContentItem[] } {
  const name = pool.find((i) => i.section === 'contact' && i.parentId === null);
  const entries = pool.filter((i) => i.section === 'contact' && i.parentId !== null && i.text.trim() !== '').sort(byOrder);
  return { name, entries };
}

/**
 * The master resume's title block (name + contact line) from the pool, and what the ATS checker
 * should find in it. Shared by the resume and the cover letter (M3-0b), so both carry the same header.
 */
export function renderHeader(
  template: ResumeTemplate,
  pool: readonly ContentItem[],
  warn: EscapeWarn,
): { tex: string; contact: AtsExpectations['contact'] } {
  const { name, entries } = contactParts(pool);
  const contactTex = entries
    .map((e) => {
      const text = escapeLatex(e.text, warn);
      const url = e.fields.url ? latexUrl(e.fields.url) : null;
      return url ? `\\href{${url}}{${text}}` : text;
    })
    .join(template.contactSeparator);
  const tex = fillSlots(template.header, {
    name: name ? escapeLatex(stripMarkup(name.text), warn) : '',
    contact: contactTex,
  });
  const contact: AtsExpectations['contact'] = {};
  if (name?.text) contact.name = stripMarkup(name.text);
  for (const e of entries) {
    if (contact.email === undefined && EMAIL.test(e.text)) contact.email = e.text;
    else if (contact.phone === undefined && PHONE.test(e.text) && (e.text.match(/\d/g) ?? []).length >= 7) contact.phone = e.text;
    else if (contact.location === undefined && e.fields.location) contact.location = e.fields.location;
  }
  return { tex, contact };
}

/**
 * Renders a resume. Sections appear in `selection.sections` order (sections the template doesn't
 * have are skipped with a warning). Skills are rendered in the template's skills section if
 * `selection.skills` is non-empty, at the position of a `skills` entry in `selection.sections`, or
 * at the end. Sections the importer kept verbatim follow the section they came after in the master.
 * The contact block always comes from the pool.
 */
export function render(template: ResumeTemplate, pool: readonly ContentItem[], selection: ResumeSelection): RenderResult {
  const warnings: string[] = [];
  const warnSet = new Set<string>();
  const warn: EscapeWarn = (m) => {
    if (!warnSet.has(m)) {
      warnSet.add(m);
      warnings.push(m);
    }
  };
  const ctx: Ctx = { pool: new Map(pool.map((i) => [i.id, i])), warnings, warn };

  const { tex: header, contact } = renderHeader(template, pool, warn);

  const byKind = new Map<ContentSection, ContentSectionTemplate>();
  for (const t of template.sections) if (t.kind === 'content' && !byKind.has(t.section)) byKind.set(t.section, t);

  // Static sections are attached to the content section that precedes them in the master.
  const staticAfter = new Map<ContentSection | null, string[]>();
  let lastContent: ContentSection | null = null;
  for (const t of template.sections) {
    if (t.kind === 'content') lastContent = t.section;
    else staticAfter.set(lastContent, [...(staticAfter.get(lastContent) ?? []), t.raw]);
  }

  const order: (TailoredSection | { section: 'skills'; items: [] })[] = [...selection.sections];
  if (selection.skills.length > 0 && !order.some((s) => s.section === 'skills')) order.push({ section: 'skills', items: [] });

  const headings: string[] = [];
  const renderedSkills: string[] = [];
  const parts: string[] = [];
  const done = new Set<ContentSection>();
  const emitStatic = (after: ContentSection | null): void => {
    for (const raw of staticAfter.get(after) ?? []) parts.push(raw);
    staticAfter.delete(after);
  };
  emitStatic(null);

  for (const sel of order) {
    if (sel.section === 'contact') continue;
    if (done.has(sel.section)) {
      warn(`section ${sel.section} is listed twice in the selection; the second one was skipped`);
      continue;
    }
    done.add(sel.section);
    const t = byKind.get(sel.section);
    if (!t) {
      warn(`the layout has no ${sel.section} section; it was skipped`);
      continue;
    }
    let entriesTex: string[];
    if (t.section === 'skills') entriesTex = renderSkillsSection(t, sel, selection.skills, ctx, renderedSkills);
    else if (t.layout === 'block') entriesTex = renderBlockSection(t, sel, ctx);
    else if (t.layout === 'row') entriesTex = renderRowSection(t, sel, ctx);
    else entriesTex = renderParagraphSection(t, sel, ctx);
    if (entriesTex.length > 0) {
      parts.push(t.headingRaw + t.prefix + entriesTex.join('') + t.suffix);
      headings.push(t.heading);
    }
    emitStatic(sel.section);
  }
  // Static sections whose anchor section wasn't rendered still appear (they are the user's own text).
  for (const raws of staticAfter.values()) parts.push(...raws);

  return {
    tex: template.preamble + header + parts.join('') + template.closing,
    warnings,
    expectations: { headings, skills: renderedSkills, contact },
  };
}
