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
import { pinnedIds } from './pinned';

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

/**
 * Removes one unit of lowest-ranked content; returns its id, or null if nothing can go.
 * Pinned ("Always include") entries are never removed: unpinned content goes first (bullets, then
 * whole projects, then trailing experience), and only then extra bullets of pinned entries.
 */
export function trimOnce(sel: ResumeSelection, pinned: ReadonlySet<string> = new Set()): string | null {
  const get = (name: 'project' | 'experience'): TailoredSection | undefined => sel.sections.find((s) => s.section === name);
  const candidates: { sec: TailoredSection; idx: number }[] = [];
  for (const name of ['project', 'experience'] as const) {
    const sec = get(name);
    if (!sec) continue;
    for (let idx = sec.items.length - 1; idx >= 0; idx--) candidates.push({ sec, idx });
  }
  const longest = (pool: { sec: TailoredSection; idx: number }[]) => {
    let best: { sec: TailoredSection; idx: number } | null = null;
    for (const c of pool) {
      const n = c.sec.items[c.idx]!.bullets.length;
      if (n > 1 && (!best || n > best.sec.items[best.idx]!.bullets.length)) best = c;
    }
    return best;
  };
  const isPinned = (c: { sec: TailoredSection; idx: number }) => pinned.has(c.sec.items[c.idx]!.itemId);
  const bullet = longest(candidates.filter((c) => !isPinned(c)));
  if (bullet) return bullet.sec.items[bullet.idx]!.bullets.pop()!.sourceItemId;
  const dropLast = (sec: TailoredSection | undefined, keep: number): string | null => {
    if (!sec) return null;
    const unpinned = sec.items.map((it, i) => ({ it, i })).filter(({ it }) => !pinned.has(it.itemId));
    if (unpinned.length === 0 || sec.items.length <= keep) return null;
    const { i } = unpinned[unpinned.length - 1]!;
    return sec.items.splice(i, 1)[0]!.itemId;
  };
  const proj = dropLast(get('project'), 0);
  if (proj) return proj;
  const exp = dropLast(get('experience'), 1);
  if (exp) return exp;
  const pinnedBullet = longest(candidates.filter(isPinned));
  if (pinnedBullet) return pinnedBullet.sec.items[pinnedBullet.idx]!.bullets.pop()!.sourceItemId;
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
  const pinned = pinnedIds(pool);
  let result = await resume.build(template, pool, sel);
  for (let i = 0; i < maxAttempts && onlyPageOverflow(result); i++) {
    const gone = trimOnce(sel, pinned);
    if (gone === null) break;
    dropped.push(gone);
    result = await resume.build(template, pool, sel);
  }
  return { result: explainPinnedOverflow(result, sel, pool, pinned), selection: sel, dropped };
}

/**
 * Still over one page with pinned entries on it: say so in the failing single_page check, so the
 * review screen tells the user what to shorten instead of only "2 page(s)".
 */
export function explainPinnedOverflow(result: BuildResult, sel: ResumeSelection, pool: readonly ContentItem[], pinned: ReadonlySet<string>): BuildResult {
  if (!result.ok || result.report.pageCount <= 1 || pinned.size === 0) return result;
  const onPage = sel.sections.flatMap((s) => s.items.map((i) => i.itemId)).filter((id) => pinned.has(id));
  if (onPage.length === 0) return result;
  const names = onPage.map((id) => {
    const top = pool.find((i) => i.id === id);
    const f = top?.fields ?? {};
    return `"${(f.title || f.org || top?.text || id).replace(/\s+/g, ' ').trim().slice(0, 80)}"`;
  });
  const detail =
    `${result.report.pageCount} page(s): your "Always include" entries (${names.join(', ')}) don't fit on one page even after ` +
    'Rozgar removed everything else it could. Shorten their bullets in Content, or turn "Always include" off for one, then prepare again.';
  return {
    ...result,
    report: {
      ...result.report,
      checks: result.report.checks.map((c) => (c.name === 'single_page' && !c.passed ? { ...c, detail: detail.slice(0, 2000) } : c)),
    },
  };
}

