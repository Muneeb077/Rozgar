/**
 * Resume diff: the master resume vs the tailored resume, per section, entry and bullet (M3-2).
 *
 * "Master" = the content items imported from the master `.tex` (`source.kind === 'tex'`), in their
 * master order. Items from GitHub, a portfolio, a text file or added by hand are in the pool but not on
 * the master resume: when the tailored resume uses them they are "added".
 *
 * Every change carries a word, never only a colour: `change` and `moved` are rendered as labels.
 */
import type { ContentItem, ContentSection, TailoredResume } from '../../../../../shared/contracts';
import { groupIssues, type ExplainedIssue } from './issues';
import type { ReviewIssue } from './m3-0c';
import { key, longestIncreasing, norm, plain, splitSkills } from './text';

export type BulletChange = 'unchanged' | 'reworded' | 'reverted' | 'added';

export interface SourceRef {
  id: string;
  /** Plain text of the source bullet (or entry text for a summary). */
  text: string;
  /** Where it came from, e.g. "master resume", "GitHub", "added by you". */
  origin: string;
}

export interface BulletDiff {
  /** Text on the tailored resume. */
  text: string;
  change: BulletChange;
  /** True when the bullet sits in a different position than on the master resume. */
  moved: boolean;
  /** The pool bullet it was written from. Null only for a source missing from the pool. */
  source: SourceRef | null;
  /** Reverted rewrites of this bullet with the reason (the AI's wording was not used). */
  reverted: ExplainedIssue[];
}

export interface Heading {
  title: string;
  org: string;
  dates: string;
  location: string;
  /** Short label for lists ("Software Developer, Acme"). */
  label: string;
}

export interface ItemDiff {
  itemId: string;
  heading: Heading;
  /** `added`: the entry is not on the master resume (pool only). `unknown`: not in the pool at all. */
  status: 'kept' | 'added' | 'unknown';
  moved: boolean;
  locked: boolean;
  bullets: BulletDiff[];
  /** Master bullets of this entry the tailored resume leaves out. */
  removed: SourceRef[];
}

export interface SectionDiff {
  section: ContentSection;
  label: string;
  items: ItemDiff[];
  /** Master entries of this section the tailored resume leaves out. */
  removedItems: { itemId: string; heading: Heading }[];
}

export interface SkillsDiff {
  /** Tailored skills in resume order with their state. */
  skills: { skill: string; change: 'kept' | 'added'; moved: boolean }[];
  /** Master skills the tailored resume leaves out. */
  removed: string[];
  /** Skills the AI chose that are not in your content (dropped by the verifier). */
  rejected: ExplainedIssue[];
}

export interface ResumeDiff {
  sections: SectionDiff[];
  skills: SkillsDiff;
  /** Reverted rewrites without a known source and invented entries (listed with the grounding issues). */
  otherIssues: ExplainedIssue[];
  counts: { reworded: number; reverted: number; added: number; removed: number; moved: number };
}

export const SECTION_LABELS: Record<ContentSection, string> = {
  contact: 'Contact',
  summary: 'Summary',
  education: 'Education',
  experience: 'Experience',
  project: 'Projects',
  skills: 'Skills',
  award: 'Awards',
};

const ORIGIN: Record<ContentItem['source']['kind'], string> = {
  tex: 'master resume',
  github: 'GitHub',
  portfolio: 'portfolio',
  textfile: 'text file',
  manual: 'added by you',
};

const byOrder = (a: ContentItem, b: ContentItem): number => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function headingOf(item: ContentItem | undefined, fallbackId: string): Heading {
  if (!item) return { title: fallbackId, org: '', dates: '', location: '', label: fallbackId };
  const f = item.fields;
  const title = norm(f.title ?? '') || norm(item.text).slice(0, 120) || item.id;
  const org = norm(f.org ?? '');
  const dates = [f.startDate, f.endDate].map((d) => norm(d ?? '')).filter(Boolean).join(' – ');
  const location = norm(f.location ?? '');
  return { title, org, dates, location, label: org && org !== title ? `${title}, ${org}` : title };
}

const isMaster = (i: ContentItem | undefined): boolean => i?.source.kind === 'tex';

/** Master bullets of an entry, in master order (a summary is its own single "bullet"). */
function masterBulletsOf(pool: readonly ContentItem[], top: ContentItem): ContentItem[] {
  if (top.section === 'summary') return isMaster(top) && top.text.trim() !== '' ? [top] : [];
  return pool.filter((c) => c.parentId === top.id && isMaster(c) && c.text.trim() !== '').sort(byOrder);
}

function ref(item: ContentItem): SourceRef {
  return { id: item.id, text: plain(item.text), origin: ORIGIN[item.source.kind] };
}

export function diffResume(
  pool: readonly ContentItem[],
  resume: TailoredResume,
  issues: readonly ReviewIssue[] = [],
): ResumeDiff {
  const byId = new Map(pool.map((i) => [i.id, i]));
  const groups = groupIssues(issues);
  const counts = { reworded: 0, reverted: 0, added: 0, removed: 0, moved: 0 };
  const sections: SectionDiff[] = [];
  const seenSections = new Set<ContentSection>();

  for (const sec of resume.sections) {
    if (sec.section === 'skills' || sec.section === 'contact') continue;
    seenSections.add(sec.section);
    const masterTops = pool.filter((i) => i.parentId === null && i.section === sec.section && isMaster(i)).sort(byOrder);
    const masterTopIndex = new Map(masterTops.map((t, i) => [t.id, i]));
    const items: ItemDiff[] = [];
    for (const it of sec.items) {
      const top = byId.get(it.itemId);
      const masterBullets = top ? masterBulletsOf(pool, top) : [];
      const masterIndex = new Map(masterBullets.map((b, i) => [b.id, i]));
      const used = new Set<string>();
      const bullets: BulletDiff[] = it.bullets.map((b) => {
        const src = byId.get(b.sourceItemId);
        used.add(b.sourceItemId);
        const reverted = groups.revertedBySource.get(b.sourceItemId) ?? [];
        let change: BulletChange;
        if (!src) change = 'reworded';
        else if (!isMaster(src)) change = 'added';
        else if (key(b.text) === key(src.text)) change = reverted.length > 0 ? 'reverted' : 'unchanged';
        else change = 'reworded';
        return { text: plain(b.text), change, moved: false, source: src ? ref(src) : null, reverted };
      });
      // Moved: master bullets outside one longest run that keeps the master order.
      const positions = it.bullets.map((b, i) => ({ i, m: masterIndex.get(b.sourceItemId) })).filter((p) => p.m !== undefined);
      const keep = longestIncreasing(positions.map((p) => p.m!));
      positions.forEach((p, k) => {
        if (!keep.has(k)) bullets[p.i]!.moved = true;
      });
      const removed = masterBullets.filter((b) => !used.has(b.id)).map(ref);
      const status: ItemDiff['status'] = !top ? 'unknown' : isMaster(top) ? 'kept' : 'added';
      items.push({ itemId: it.itemId, heading: headingOf(top, it.itemId), status, moved: false, locked: top?.locked ?? false, bullets, removed });
      for (const b of bullets) {
        if (b.change === 'reworded') counts.reworded++;
        if (b.change === 'reverted') counts.reverted++;
        if (b.change === 'added') counts.added++;
        if (b.moved) counts.moved++;
      }
      if (status === 'added') counts.added++;
      counts.removed += removed.length;
    }
    // Moved entries: master entries outside one longest run that keeps the master order.
    const tops = items.map((d, i) => ({ i, m: masterTopIndex.get(d.itemId) })).filter((p) => p.m !== undefined);
    const keepTops = longestIncreasing(tops.map((p) => p.m!));
    tops.forEach((p, k) => {
      if (!keepTops.has(k)) {
        items[p.i]!.moved = true;
        counts.moved++;
      }
    });
    const present = new Set(sec.items.map((i) => i.itemId));
    const removedItems = masterTops.filter((t) => !present.has(t.id)).map((t) => ({ itemId: t.id, heading: headingOf(t, t.id) }));
    counts.removed += removedItems.length;
    sections.push({ section: sec.section, label: SECTION_LABELS[sec.section], items, removedItems });
  }

  // Master sections the tailored resume drops completely (e.g. Projects).
  const leftOut = new Map<ContentSection, ContentItem[]>();
  for (const i of pool) {
    if (i.parentId !== null || !isMaster(i) || i.section === 'skills' || i.section === 'contact' || seenSections.has(i.section)) continue;
    leftOut.set(i.section, [...(leftOut.get(i.section) ?? []), i]);
  }
  for (const [section, tops] of leftOut) {
    const removedItems = tops.sort(byOrder).map((t) => ({ itemId: t.id, heading: headingOf(t, t.id) }));
    counts.removed += removedItems.length;
    sections.push({ section, label: SECTION_LABELS[section], items: [], removedItems });
  }

  const skills = diffSkills(pool, resume.skills, groups.resumeSkills);
  counts.added += skills.skills.filter((s) => s.change === 'added').length;
  counts.removed += skills.removed.length;
  counts.moved += skills.skills.filter((s) => s.moved).length;

  return { sections, skills, otherIssues: [...groups.revertedOther, ...groups.resumeEntries], counts };
}

function diffSkills(pool: readonly ContentItem[], tailored: readonly string[], rejected: ExplainedIssue[]): SkillsDiff {
  const master: string[] = [];
  for (const g of pool.filter((i) => i.section === 'skills' && i.parentId === null && isMaster(i)).sort(byOrder)) {
    for (const s of splitSkills(g.text)) if (!master.includes(s)) master.push(s);
  }
  const mIndex = new Map(master.map((s, i) => [s, i]));
  const skills = tailored.map((skill) => ({ skill, change: mIndex.has(skill) ? ('kept' as const) : ('added' as const), moved: false }));
  const positions = skills.map((s, i) => ({ i, m: mIndex.get(s.skill) })).filter((p) => p.m !== undefined);
  const keep = longestIncreasing(positions.map((p) => p.m!));
  positions.forEach((p, k) => {
    if (!keep.has(k)) skills[p.i]!.moved = true;
  });
  const chosen = new Set(tailored);
  return { skills, removed: master.filter((s) => !chosen.has(s)), rejected };
}

/** Plain-text view of the tailored resume (what the ATS reads), used where no PDF preview exists. */
export function resumeText(pool: readonly ContentItem[], resume: TailoredResume): string {
  const byId = new Map(pool.map((i) => [i.id, i]));
  const out: string[] = [];
  for (const sec of resume.sections) {
    if (sec.section === 'contact') continue;
    out.push(SECTION_LABELS[sec.section].toUpperCase());
    if (sec.section === 'skills') {
      out.push(resume.skills.join(', '));
      out.push('');
      continue;
    }
    for (const it of sec.items) {
      const h = headingOf(byId.get(it.itemId), it.itemId);
      if (sec.section !== 'summary') out.push([h.label, h.location, h.dates].filter(Boolean).join(' | '));
      for (const b of it.bullets) out.push(sec.section === 'summary' ? plain(b.text) : `• ${plain(b.text)}`);
    }
    out.push('');
  }
  return out.join('\n').trim();
}
