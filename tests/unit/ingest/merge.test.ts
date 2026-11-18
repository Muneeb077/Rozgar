import { describe, expect, it } from 'vitest';
import { mergeSupplementary, similarity } from '../../../src/main/ingest';
import type { ContentItem } from '../../../src/shared/contracts/content';
import { texItem } from './helpers';

function gh(id: string, title: string, text: string, extra: Partial<ContentItem> = {}): ContentItem {
  return {
    id,
    parentId: null,
    section: 'project',
    text,
    fields: { title },
    source: { kind: 'github', ref: `octocat/${title}` },
    locked: false, pinned: false,
    order: 0,
    ...extra,
  };
}

describe('mergeSupplementary', () => {
  it('adds new items after the existing ones of their section', () => {
    const existing = [texItem('proj-rozgar', 'Rozgar', 'Job assistant', { order: 0 }), texItem('proj-other', 'Other', 'x', { order: 1 })];
    const out = mergeSupplementary(existing, [gh('gh-a', 'Alpha', 'A tool'), gh('gh-b', 'Beta', 'B tool')]);
    expect(out.result).toEqual({ added: 2, updated: 0, skipped: 0, warnings: [] });
    expect(out.upserts.map((i) => [i.id, i.order])).toEqual([
      ['gh-a', 2],
      ['gh-b', 3],
    ]);
  });

  it('never overwrites a tex item with the same title, nor its id', () => {
    const tex = texItem('proj-rozgar', 'Rozgar', 'Electron app that finds jobs');
    const out = mergeSupplementary(
      [tex],
      [gh('gh-octocat-rozgar', 'rozgar', 'Different description'), gh('proj-rozgar', 'Zzz', 'collides with the tex id')],
    );
    expect(out.upserts).toEqual([]);
    expect(out.result).toMatchObject({ added: 0, updated: 0, skipped: 2 });
  });

  it('skips children of an item skipped as a duplicate of a protected one', () => {
    const tex = texItem('proj-bot', 'Plant Bot', 'x');
    const parent: ContentItem = { ...gh('txt-bot', 'Plant Bot', ''), source: { kind: 'textfile', ref: 'a.md:1' } };
    const child: ContentItem = { ...parent, id: 'txt-bot.b1', parentId: 'txt-bot', fields: {}, text: 'A bullet' };
    const out = mergeSupplementary([tex], [child, parent]);
    expect(out.upserts).toEqual([]);
    expect(out.result.skipped).toBe(2);
  });

  it('updates an unlocked item of the same source in place (keeps id and order)', () => {
    const old = gh('gh-a', 'Alpha', 'Old text', { order: 7 });
    const out = mergeSupplementary([old], [gh('gh-a', 'Alpha', 'New text', { order: 0 })]);
    expect(out.result).toMatchObject({ added: 0, updated: 1, skipped: 0 });
    expect(out.upserts).toEqual([{ ...old, text: 'New text' }]);
  });

  it('matches a renamed id by title within the same source', () => {
    const old = gh('txt-old-id', 'Alpha', 'Old text');
    const out = mergeSupplementary([old], [gh('txt-new-id', 'alpha', 'New text')]);
    expect(out.result).toMatchObject({ added: 0, updated: 1 });
    expect(out.upserts[0]!.id).toBe('txt-old-id');
  });

  it('matches untitled bullets by text similarity', () => {
    const parent = gh('gh-a', 'Alpha', 'x');
    const bullet = { ...gh('gh-a.b1', '', 'Reduced water use by thirty percent over the summer'), parentId: 'gh-a', fields: {} };
    const reworded = { ...bullet, id: 'gh-a.b9', text: 'Reduced water use by thirty percent over a summer' };
    const out = mergeSupplementary([parent, bullet], [parent, reworded]);
    expect(out.result).toMatchObject({ added: 0, updated: 1, skipped: 1 });
    expect(out.upserts[0]!.id).toBe('gh-a.b1');
  });

  it('keeps a locked item verbatim but still updates its children', () => {
    const parent = gh('gh-a', 'Alpha', 'Keep me', { locked: true, pinned: false });
    const child = { ...gh('gh-a.b1', '', 'old bullet'), parentId: 'gh-a', fields: {} };
    const out = mergeSupplementary([parent, child], [gh('gh-a', 'Alpha', 'Changed'), { ...child, text: 'new bullet' }]);
    expect(out.upserts).toEqual([{ ...child, text: 'new bullet' }]);
    expect(out.result).toMatchObject({ updated: 1, skipped: 1 });
  });

  it('does not overwrite a manual item or another supplementary source', () => {
    const manual: ContentItem = { ...gh('m-1', 'Alpha', 'mine'), source: { kind: 'manual', ref: 'user' } };
    const portfolio: ContentItem = { ...gh('pf-1', 'Beta', 'from site'), source: { kind: 'portfolio', ref: 'https://x.example.com/' } };
    const out = mergeSupplementary([manual, portfolio], [gh('gh-alpha', 'Alpha', 'gh'), gh('gh-beta', 'Beta', 'gh')]);
    expect(out.upserts).toEqual([]);
    expect(out.result.skipped).toBe(2);
  });

  it('keeps only the first of two near-identical candidates from one import', () => {
    const out = mergeSupplementary([], [gh('pf-a', 'Weather', 'one'), gh('pf-b', 'weather', 'two')]);
    expect(out.upserts.map((i) => i.id)).toEqual(['pf-a']);
    expect(out.result).toMatchObject({ added: 1, skipped: 1 });
  });

  it('warns about a child whose parent is nowhere', () => {
    const orphan = { ...gh('gh-x.b1', '', 'orphan'), parentId: 'gh-x', fields: {} };
    const out = mergeSupplementary([], [orphan]);
    expect(out.result.skipped).toBe(1);
    expect(out.result.warnings[0]).toContain('parent is missing');
  });
});

describe('similarity', () => {
  it('is a word-set Dice coefficient, case and accent insensitive', () => {
    expect(similarity('Résumé builder', 'resume BUILDER')).toBe(1);
    expect(similarity('a b c d', 'a b c e')).toBe(0.75);
    expect(similarity('', 'x')).toBe(0);
  });
});
