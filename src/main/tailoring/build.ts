/**
 * Render + compile + ATS check of a verified selection (`createResumeService().build()`), keeping the
 * resume on one page: while the only failing ATS check is `single_page`, drop the lowest-ranked
 * content and retry (bounded). Lowest-ranked = the last bullet of the entry with the most bullets,
 * projects before experience and later entries before earlier ones; then whole trailing projects;
 * then trailing experience entries (one is always kept). Education and skills are never trimmed.
 */
import type { ContentItem } from '../../shared/contracts/content';
import type { TailoredSection } from '../../shared/contracts/tailoring';
import type { BuildResult, ResumeService } from '../resume';
import type { ResumeSelection } from '../resume/renderer';
import type { ResumeTemplate } from '../resume/template';

export const MAX_TRIM_ATTEMPTS = 8;

export interface TrimmedBuild {
  result: BuildResult;
  /** The selection that was rendered (after trimming). */
  selection: ResumeSelection;
  /** What was removed to fit one page (item / source ids). */
  dropped: string[];
}

const clone = (s: ResumeSelection): ResumeSelection => ({
  skills: [...s.skills],
  sections: s.sections.map((sec) => ({ section: sec.section, items: sec.items.map((i) => ({ itemId: i.itemId, bullets: [...i.bullets] })) })),
});

/** Removes one unit of lowest-ranked content; returns its id, or null if nothing can go. */
export function trimOnce(sel: ResumeSelection): string | null {
  const get = (name: 'project' | 'experience'): TailoredSection | undefined => sel.sections.find((s) => s.section === name);
  const candidates: { sec: TailoredSection; idx: number }[] = [];
  for (const name of ['project', 'experience'] as const) {
    const sec = get(name);
    if (!sec) continue;
    for (let idx = sec.items.length - 1; idx >= 0; idx--) candidates.push({ sec, idx });
  }
  let best: { sec: TailoredSection; idx: number } | null = null;
  for (const c of candidates) {
    const n = c.sec.items[c.idx]!.bullets.length;
    if (n > 1 && (!best || n > best.sec.items[best.idx]!.bullets.length)) best = c;
  }
  if (best) {
    const removed = best.sec.items[best.idx]!.bullets.pop()!;
    return removed.sourceItemId;
  }
  const proj = get('project');
  if (proj && proj.items.length > 0) return proj.items.pop()!.itemId;
  const exp = get('experience');
  if (exp && exp.items.length > 1) return exp.items.pop()!.itemId;
  return null;
}

/** Over one page (other checks may fail only because of the overflow, so they are not required to pass). */
const onlyPageOverflow = (r: BuildResult): boolean => r.ok && r.report.pageCount > 1;

export async function buildOnePage(
  resume: Pick<ResumeService, 'build'>,
  template: ResumeTemplate,
  pool: readonly ContentItem[],
  selection: ResumeSelection,
  maxAttempts = MAX_TRIM_ATTEMPTS,
): Promise<TrimmedBuild> {
  const sel = clone(selection);
  const dropped: string[] = [];
  let result = await resume.build(template, pool, sel);
  for (let i = 0; i < maxAttempts && onlyPageOverflow(result); i++) {
    const gone = trimOnce(sel);
    if (gone === null) break;
    dropped.push(gone);
    result = await resume.build(template, pool, sel);
  }
  return { result, selection: sel, dropped };
}
