/**
 * "Always include" entries (ContentItem.pinned). The AI is told to select them; when it leaves one
 * out, code adds it back here with its own pool bullets, word for word (so nothing new needs grounding),
 * in the template's section order. One-page trimming (build.ts) never removes a pinned entry.
 */
import type { ContentItem, ContentSection } from '../../shared/contracts/content';
import type { TailoredSection } from '../../shared/contracts/tailoring';
import type { ResumeSelection } from '../resume/renderer';

/** Bullets a re-added pinned entry starts with (the prompt's per-entry limit). */
export const PINNED_BULLETS = 4;

const byOrder = (a: ContentItem, b: ContentItem) => a.order - b.order || a.id.localeCompare(b.id);

/** Ids of the pinned top-level entries in the pool. */
export function pinnedIds(pool: readonly ContentItem[]): Set<string> {
  return new Set(pool.filter((i) => i.pinned && i.parentId === null).map((i) => i.id));
}

/**
 * Returns the selection with every pinned entry present. Entries the AI already chose are untouched;
 * missing ones are appended to their section (created in `sectionOrder` position if absent). Pinned
 * entries in a section the template doesn't render are skipped (they could not appear anyway).
 */
export function includePinned(selection: ResumeSelection, pool: readonly ContentItem[], sectionOrder: readonly ContentSection[]): ResumeSelection {
  const pinned = pool.filter((i) => i.pinned && i.parentId === null && i.section !== 'skills' && i.section !== 'contact').sort(byOrder);
  if (pinned.length === 0) return selection;
  const chosen = new Set(selection.sections.flatMap((s) => s.items.map((i) => i.itemId)));
  const sections: TailoredSection[] = selection.sections.map((s) => ({ section: s.section, items: [...s.items] }));
  for (const top of pinned) {
    if (chosen.has(top.id) || !sectionOrder.includes(top.section)) continue;
    const bullets = pool
      .filter((b) => b.parentId === top.id && b.text.trim() !== '')
      .sort(byOrder)
      .slice(0, PINNED_BULLETS)
      .map((b) => ({ text: b.text, sourceItemId: b.id }));
    let sec = sections.find((s) => s.section === top.section);
    if (!sec) {
      sec = { section: top.section, items: [] };
      const rank = sectionOrder.indexOf(top.section);
      const at = sections.findIndex((s) => sectionOrder.indexOf(s.section) > rank);
      sections.splice(at === -1 ? sections.length : at, 0, sec);
    }
    sec.items.push({ itemId: top.id, bullets });
    chosen.add(top.id);
  }
  return { skills: selection.skills, sections };
}
