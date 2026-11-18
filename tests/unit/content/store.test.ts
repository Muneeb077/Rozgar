import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ContentItem } from '../../../src/shared/contracts/content';
import {
  createContentRepo,
  importMasterTex,
  mergeTexImport,
  readTexFileCapped,
  registerContentHandlers,
  type ContentRepo,
} from '../../../src/main/content';
import type { IpcHandlers } from '../../../src/main/ipc/router';
import { importTex } from '../../../src/main/resume';
import { openTestDb, type TestDb } from '../../helpers/discovery-db';
import { readResumeFixture } from '../../helpers/resume';
import { tempDir } from '../../helpers/security-core';

let t: TestDb;
let repo: ContentRepo;

beforeEach(async () => {
  t = await openTestDb('rozgar-content-');
  repo = createContentRepo(t.db.orm);
});
afterEach(() => t.cleanup());

const master = () => readResumeFixture('master.tex');

describe('ContentRepo', () => {
  it('imports the master resume: items and template', () => {
    const res = importMasterTex(repo, master(), 'master.tex');
    expect(res.added).toBeGreaterThan(20);
    expect(res.updated).toBe(0);
    const items = repo.list();
    const src = items.find((i) => i.id === 'exp-lighthouse-data-systems-2024.b1')?.source;
    expect(src?.kind).toBe('tex');
    expect(src?.ref).toMatch(/^master\.tex:\d+$/);
    const tpl = repo.getTemplate();
    expect(tpl?.sourceName).toBe('master.tex');
    expect(tpl?.template.sections.length).toBeGreaterThan(2);
  });

  it('re-import is idempotent and keeps locked / edited-locked items', () => {
    importMasterTex(repo, master(), 'master.tex');
    const again = importMasterTex(repo, master(), 'master.tex');
    expect(again.added).toBe(0);
    expect(again.updated).toBe(0);
    repo.update({ id: 'proj-pantrypal.b1', text: 'My own wording.', locked: true, pinned: false });
    const edited = master().replace('Built a full-stack recipe planner', 'Built a recipe planner');
    importMasterTex(repo, edited, 'master.tex');
    expect(repo.get('proj-pantrypal.b1')?.text).toBe('My own wording.');
  });

  it('upsert updates in place and never cascade-deletes bullets (ON CONFLICT DO UPDATE)', () => {
    importMasterTex(repo, master(), 'master.tex');
    const parent = repo.get('proj-chess-arena')!;
    repo.upsert([{ ...parent, fields: { ...parent.fields, url: 'https://example.org/chess' } }]);
    expect(repo.list().filter((i) => i.parentId === 'proj-chess-arena')).toHaveLength(3);
  });

  it('create assigns ids and a manual source; remove deletes bullets with the heading', () => {
    const top = repo.create({ parentId: null, section: 'project', text: '', fields: { title: 'Side Project' }, locked: false, pinned: false });
    expect(top.id).toBe('man-proj-1');
    expect(top.source).toEqual({ kind: 'manual', ref: 'user' });
    const b = repo.create({ parentId: top.id, section: 'project', text: 'Wrote a parser.', fields: {}, locked: false, pinned: false });
    expect(b.id).toBe('man-proj-1.m1');
    expect(b.order).toBe(0);
    const b2 = repo.create({ parentId: top.id, section: 'project', text: 'Second.', fields: {}, locked: false, pinned: false });
    expect(b2.order).toBe(1);
    expect(() => repo.create({ parentId: b.id, section: 'project', text: 'x', fields: {}, locked: false, pinned: false })).toThrow(/cannot have bullets/);
    expect(repo.remove(top.id)).toBe(true);
    expect(repo.get(b.id)).toBeNull();
    expect(repo.remove(top.id)).toBe(false);
  });

  it('update never changes the source', () => {
    importMasterTex(repo, master(), 'master.tex');
    const u = repo.update({ id: 'proj-pantrypal.b2', text: 'Changed.' });
    expect(u.source.kind).toBe('tex');
    expect(() => repo.update({ id: 'nope', text: 'x' })).toThrow(/does not exist/);
  });
});

describe('mergeTexImport', () => {
  it('never overwrites items from another source, and skips their bullets', () => {
    const imp = importTex(master(), { sourceName: 'master.tex' }).items;
    const manual: ContentItem = { ...imp.find((i) => i.id === 'proj-chess-arena')!, source: { kind: 'manual', ref: 'user' } };
    const out = mergeTexImport([manual], imp);
    expect(out.upserts.some((i) => i.id === 'proj-chess-arena' || i.parentId === 'proj-chess-arena')).toBe(false);
    expect(out.result.warnings.join(' ')).toMatch(/another source/);
  });

  it('reports stale tex items without deleting them', () => {
    const imp = importTex(master(), { sourceName: 'master.tex' }).items;
    const stale: ContentItem = { ...imp[imp.length - 1]!, id: 'exp-old-2010' };
    const out = mergeTexImport([stale], imp);
    expect(out.result.warnings.join(' ')).toMatch(/1 item\(s\) from the previous master/);
  });
});

describe('content handlers', () => {
  it('importTex uses the injected dialog; cancel returns null', async () => {
    const handlers: IpcHandlers = {};
    let path: string | null = null;
    let changes = 0;
    registerContentHandlers(handlers, {
      repo,
      chooseTexFile: () => Promise.resolve(path),
      readTexFile: () => Promise.resolve({ fileName: 'master.tex', text: master() }),
      onChanged: () => changes++,
    });
    const ctx = { event: {} as never };
    expect(await handlers['content.importTex']!(undefined, ctx)).toBeNull();
    path = '/x/master.tex';
    const res = await handlers['content.importTex']!(undefined, ctx);
    expect(res?.added).toBeGreaterThan(20);
    expect(changes).toBe(1);
    expect((await handlers['content.list']!(undefined, ctx)).length).toBe(res!.added);
    await expect(Promise.resolve().then(() => handlers['content.remove']!({ id: 'missing' }, ctx))).rejects.toThrow(/does not exist/);
  });

  it('importTex rejects a non-tex file and a non-LaTeX file with a user message', async () => {
    const handlers: IpcHandlers = {};
    registerContentHandlers(handlers, {
      repo,
      chooseTexFile: () => Promise.resolve('/x/resume.tex'),
      readTexFile: () => Promise.resolve({ fileName: 'resume.tex', text: 'hello' }),
    });
    await expect(handlers['content.importTex']!(undefined, { event: {} as never })).rejects.toThrow(/does not look like a LaTeX resume/);
  });
});

describe('readTexFileCapped', () => {
  it('reads a .tex file, refuses other extensions, directories and big files', async () => {
    const tmp = tempDir('rozgar-tex-');
    try {
      const f = join(tmp.dir, 'a.tex');
      writeFileSync(f, '\\begin{document}x\\end{document}');
      expect((await readTexFileCapped(f)).fileName).toBe('a.tex');
      await expect(readTexFileCapped(join(tmp.dir, 'a.txt'))).rejects.toThrow(/Only .tex/);
      const d = join(tmp.dir, 'd.tex');
      mkdirSync(d);
      await expect(readTexFileCapped(d)).rejects.toThrow(/regular files/);
      writeFileSync(join(tmp.dir, 'big.tex'), 'x'.repeat(2000));
      await expect(readTexFileCapped(join(tmp.dir, 'big.tex'), 1000)).rejects.toThrow(/too large/);
    } finally {
      tmp.cleanup();
    }
  });
});
