/**
 * "Always include" entries (ContentItem.pinned): re-added when the AI leaves them out, never removed
 * by one-page trimming, named in the single_page check when they still don't fit, kept across a
 * master-resume re-import, and only allowed on whole entries.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ContentItem, ContentSection } from '../../../src/shared/contracts/content';
import { createContentRepo, importMasterTex, mergeTexImport, type ContentRepo } from '../../../src/main/content';
import type { BuildResult } from '../../../src/main/resume';
import type { ResumeSelection } from '../../../src/main/resume/renderer';
import { explainPinnedOverflow, trimOnce } from '../../../src/main/tailoring/build';
import { includePinned, pinnedIds, PINNED_BULLETS } from '../../../src/main/tailoring/pinned';
import { trustedPoolText } from '../../../src/main/tailoring/pool-context';
import { TAILOR_SYSTEM_PROMPT } from '../../../src/main/tailoring/prompts';
import { openTestDb, type TestDb } from '../../helpers/discovery-db';
import { readResumeFixture } from '../../helpers/resume';

let n = 0;
const item = (id: string, section: ContentSection, opts: Partial<ContentItem> = {}): ContentItem => ({
  id,
  parentId: null,
  section,
  text: '',
  fields: {},
  source: { kind: 'tex', ref: `master.tex:${n}` },
  locked: false,
  pinned: false,
  order: n++,
  ...opts,
});
const bullet = (id: string, parentId: string, text: string, order: number): ContentItem =>
  item(id, 'project', { parentId, text, order });

const ORDER: ContentSection[] = ['summary', 'experience', 'project', 'education'];

function pool(): ContentItem[] {
  n = 0;
  return [
    item('exp-a', 'experience', { fields: { title: 'Developer', org: 'Acme' } }),
    { ...bullet('exp-a.b1', 'exp-a', 'Built the billing service', 0), section: 'experience' },
    item('proj-x', 'project', { fields: { title: 'Rozgar' }, pinned: true }),
    ...[1, 2, 3, 4, 5].map((k) => bullet(`proj-x.b${k}`, 'proj-x', `Rozgar bullet ${k}`, k)),
    item('proj-y', 'project', { fields: { title: 'Side project' } }),
    bullet('proj-y.b1', 'proj-y', 'Side bullet', 0),
    item('edu-1', 'education', { fields: { title: 'BSc', org: 'UofT' } }),
  ];
}

describe('includePinned', () => {
  it('adds a pinned entry the AI left out, with its own bullets word for word (capped), in its section', () => {
    const sel: ResumeSelection = { skills: [], sections: [{ section: 'experience', items: [{ itemId: 'exp-a', bullets: [] }] }, { section: 'education', items: [{ itemId: 'edu-1', bullets: [] }] }] };
    const out = includePinned(sel, pool(), ORDER);
    expect(out.sections.map((s) => s.section)).toEqual(['experience', 'project', 'education']);
    const proj = out.sections.find((s) => s.section === 'project')!;
    expect(proj.items).toHaveLength(1);
    expect(proj.items[0]!.itemId).toBe('proj-x');
    expect(proj.items[0]!.bullets).toEqual(
      [1, 2, 3, 4].map((k) => ({ text: `Rozgar bullet ${k}`, sourceItemId: `proj-x.b${k}` })),
    );
    expect(proj.items[0]!.bullets).toHaveLength(PINNED_BULLETS);
    // The input is not mutated.
    expect(sel.sections.map((s) => s.section)).toEqual(['experience', 'education']);
  });

  it('leaves a pinned entry the AI already chose alone (no duplicate, its tailored bullets kept)', () => {
    const sel: ResumeSelection = { skills: [], sections: [{ section: 'project', items: [{ itemId: 'proj-x', bullets: [{ text: 'Reworded', sourceItemId: 'proj-x.b1' }] }] }] };
    expect(includePinned(sel, pool(), ORDER)).toEqual(sel);
  });

  it('skips a pinned entry whose section the template does not render; no pins = unchanged', () => {
    const sel: ResumeSelection = { skills: [], sections: [] };
    expect(includePinned(sel, pool(), ['experience']).sections).toEqual([]);
    const unpinned = pool().map((i) => ({ ...i, pinned: false }));
    expect(includePinned(sel, unpinned, ORDER)).toBe(sel);
  });
});

describe('trimOnce with pinned entries', () => {
  const sel = (): ResumeSelection => ({
    skills: [],
    sections: [
      { section: 'experience', items: [{ itemId: 'exp-a', bullets: [{ text: 'e1', sourceItemId: 'exp-a.b1' }] }] },
      {
        section: 'project',
        items: [
          { itemId: 'proj-x', bullets: [1, 2, 3].map((k) => ({ text: `x${k}`, sourceItemId: `proj-x.b${k}` })) },
          { itemId: 'proj-y', bullets: [1, 2].map((k) => ({ text: `y${k}`, sourceItemId: `proj-y.b${k}` })) },
        ],
      },
    ],
  });
  const pins = new Set(['proj-x']);

  it('trims unpinned content first, then whole unpinned projects, then pinned bullets, never the pinned entry', () => {
    const s = sel();
    const removed: (string | null)[] = [];
    for (let i = 0; i < 6; i++) removed.push(trimOnce(s, pins));
    // proj-y's extra bullet, then proj-y itself, then proj-x's extra bullets, then nothing left to take.
    expect(removed).toEqual(['proj-y.b2', 'proj-y', 'proj-x.b3', 'proj-x.b2', null, null]);
    const proj = s.sections.find((x) => x.section === 'project')!;
    expect(proj.items.map((i) => i.itemId)).toEqual(['proj-x']);
    expect(proj.items[0]!.bullets).toHaveLength(1);
    // The one experience entry is kept as before.
    expect(s.sections.find((x) => x.section === 'experience')!.items).toHaveLength(1);
  });

  it('without pins it behaves as before (longest entry first, then trailing projects)', () => {
    const s = sel();
    expect(trimOnce(s)).toBe('proj-x.b3');
  });
});

describe('explainPinnedOverflow', () => {
  const overflow = (pages: number): BuildResult => ({
    ok: true,
    tex: '',
    pdf: new Uint8Array(),
    warnings: [],
    report: { passed: false, pageCount: pages, checks: [{ name: 'single_page', passed: pages === 1, detail: `${pages} page(s)` }] },
  });
  const onPage: ResumeSelection = { skills: [], sections: [{ section: 'project', items: [{ itemId: 'proj-x', bullets: [] }] }] };

  it('names the pinned entries in the failing single_page check', () => {
    const p = pool();
    const out = explainPinnedOverflow(overflow(2), onPage, p, pinnedIds(p));
    const detail = (out as { report: { checks: { name: string; detail: string }[] } }).report.checks[0]!.detail;
    expect(detail).toContain('"Rozgar"');
    expect(detail).toMatch(/Always include/);
    expect(detail).toMatch(/Shorten/);
  });

  it('leaves one-page results and pin-free pools alone', () => {
    const p = pool();
    expect(explainPinnedOverflow(overflow(1), onPage, p, pinnedIds(p))).toEqual(overflow(1));
    expect(explainPinnedOverflow(overflow(2), onPage, p, new Set())).toEqual(overflow(2));
  });
});

describe('prompt and pool context', () => {
  it('marks pinned entries for the AI and tells it to include them', () => {
    expect(trustedPoolText(pool())).toContain('[entry proj-x] Rozgar (always include)');
    expect(trustedPoolText(pool())).not.toContain('[entry proj-y] Side project (always include)');
    expect(TAILOR_SYSTEM_PROMPT).toContain('every entry marked (always include)');
  });
});

describe('content store', () => {
  let t: TestDb;
  let repo: ContentRepo;
  beforeEach(async () => {
    t = await openTestDb('rozgar-pinned-');
    repo = createContentRepo(t.db.orm);
  });
  afterEach(() => t.cleanup());

  it('pins and unpins an entry; refuses a pin on a bullet', () => {
    const top = repo.create({ section: 'project', parentId: null, text: '', fields: { title: 'P' }, locked: false, pinned: false });
    const b = repo.create({ section: 'project', parentId: top.id, text: 'b', fields: {}, locked: false, pinned: false });
    expect(repo.update({ id: top.id, pinned: true }).pinned).toBe(true);
    expect(repo.get(top.id)!.pinned).toBe(true);
    expect(repo.update({ id: top.id, pinned: false }).pinned).toBe(false);
    expect(() => repo.update({ id: b.id, pinned: true })).toThrow(/whole entry/);
    expect(() => repo.create({ section: 'project', parentId: top.id, text: 'c', fields: {}, locked: false, pinned: true })).toThrow(/whole entry/);
  });

  it('a re-import of the master resume keeps the user’s pins', () => {
    importMasterTex(repo, readResumeFixture('master.tex'), 'master.tex');
    const proj = repo.list().find((i) => i.section === 'project' && i.parentId === null)!;
    repo.update({ id: proj.id, pinned: true });
    // A changed re-import updates the entry in place (text/fields), not the pin.
    const changed = repo.list().map((i) => (i.id === proj.id ? { ...i, text: `${i.text} (edited upstream)`, pinned: false } : i));
    const { upserts } = mergeTexImport(repo.list(), changed);
    const up = upserts.find((i) => i.id === proj.id)!;
    expect(up.pinned).toBe(true);
    importMasterTex(repo, readResumeFixture('master.tex'), 'master.tex');
    expect(repo.get(proj.id)!.pinned).toBe(true);
  });
});
