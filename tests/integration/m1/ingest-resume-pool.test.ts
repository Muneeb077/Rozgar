/**
 * M1 tester A — integration: tex import + GitHub / text-file ingestion into one content pool
 * (backed by the real `content_item` table), then rendered and compiled by the resume pipeline.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { ContentItemSchema, type ContentItem } from '../../../src/shared/contracts/content';
import { createIngestService, type ContentStore } from '../../../src/main/ingest';
import { createResumeService, importTex, render, selectAll } from '../../../src/main/resume';
import { initDatabase, type RozgarDb } from '../../../src/main/db/client';
import { contentItem } from '../../../src/main/db/schema';
import { createAppPaths, preparePrivateDirs } from '../../../src/main/paths';
import { MIGRATIONS_FOLDER, fakeKeyWrapper, tempDir } from '../../helpers/security-core';
import { COMPILE_TIMEOUT, readResumeFixture, texEngine } from '../../helpers/resume';
import { fixture, json, noSleep, testClient } from '../../unit/ingest/helpers';

let tmp: ReturnType<typeof tempDir>;
let db: RozgarDb;

beforeEach(async () => {
  tmp = tempDir('rozgar-ta-pool-');
  const paths = createAppPaths(tmp.dir);
  preparePrivateDirs(paths);
  db = await initDatabase({ paths, keyWrapper: fakeKeyWrapper(), migrationsFolder: MIGRATIONS_FOLDER });
});
afterEach(() => {
  db.close();
  tmp.cleanup();
});

const toRow = (i: ContentItem) => ({
  id: i.id,
  parentId: i.parentId,
  section: i.section,
  text: i.text,
  fields: i.fields,
  sourceKind: i.source.kind,
  sourceRef: i.source.ref,
  locked: i.locked,
  pinned: i.pinned,
  order: i.order,
});

/** A content store over the real table, upserting with ON CONFLICT DO UPDATE (not INSERT OR REPLACE). */
interface SyncStore {
  all(): ContentItem[];
  list(): ContentItem[];
  upsert(items: readonly ContentItem[]): void;
}

function dbStore(d: RozgarDb): SyncStore {
  const all = (): ContentItem[] =>
    d.orm
      .select()
      .from(contentItem)
      .all()
      .map((r) => ({
        id: r.id,
        parentId: r.parentId,
        section: r.section,
        text: r.text,
        fields: r.fields,
        source: { kind: r.sourceKind, ref: r.sourceRef },
        locked: r.locked,
        pinned: r.pinned,
        order: r.order,
      }));
  return {
    all,
    list: all,
    upsert(items: readonly ContentItem[]): void {
      d.sqlite.transaction(() => {
        for (const i of items) {
          const row = toRow(i);
          d.orm
            .insert(contentItem)
            .values(row)
            .onConflictDoUpdate({ target: contentItem.id, set: { ...row, updatedAt: sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` } })
            .run();
        }
      })();
    },
  };
}

const page1 = JSON.parse(fixture('github/repos-octocat-page1.json')) as unknown[];
const readme = JSON.parse(fixture('github/readme-spoon-knife.json')) as unknown;

function services(store: ContentStore) {
  const { http } = testClient({
    'api.github.com/users/octocat/repos': json(page1),
    'api.github.com/repos/octocat/Spoon-Knife/readme': json(readme),
  });
  return createIngestService({ http, content: store, github: { retry: noSleep } });
}

describe('content pool seam (tex + github + text file)', () => {
  it('tex, github and textfile items share one table; re-imports are idempotent at the DB level', async () => {
    const store = dbStore(db);
    const tex = importTex(readResumeFixture('master.tex'));
    store.upsert(tex.items);
    const svc = services(store);

    const gh1 = await svc.github('octocat');
    const md = '# Projects\n\n## Weather App\nA small weather dashboard for Halifax.\n- Built with **React** & 100% tests\n- Deployed on Fly.io\n';
    const tf1 = await svc.textFile('notes.md', Buffer.from(md));
    expect(gh1.added).toBeGreaterThan(0);
    expect(tf1.added).toBe(3);

    const snapshot = store.all();
    for (const i of snapshot) expect(ContentItemSchema.safeParse(i).success).toBe(true);
    // Every tex item is untouched by the supplementary imports.
    for (const t of tex.items) expect(snapshot.find((i) => i.id === t.id)).toEqual(t);

    const gh2 = await svc.github('octocat');
    const tf2 = await svc.textFile('notes.md', Buffer.from(md));
    expect([gh2.added, gh2.updated, tf2.added, tf2.updated]).toEqual([0, 0, 0, 0]);
    expect(store.all()).toEqual(snapshot);

    // Editing the file updates in place and keeps the bullets (FK parent stays, no cascade).
    const tf3 = await svc.textFile('notes.md', Buffer.from(md.replace('Halifax', 'Halifax, NS')));
    expect(tf3).toMatchObject({ added: 0, updated: 1 });
    expect(store.all().filter((i) => i.parentId === 'txt-notes-weather-app')).toHaveLength(2);
  });

  it('INSERT OR REPLACE would cascade-delete children: the M3 store must use ON CONFLICT DO UPDATE', () => {
    // Documents the constraint for M3: content_item.parent_id is ON DELETE CASCADE and foreign_keys=ON.
    const tex = importTex(readResumeFixture('master.tex'));
    dbStore(db).upsert(tex.items);
    const parent = tex.items.find((i) => i.parentId === null && tex.items.some((c) => c.parentId === i.id))!;
    const before = db.sqlite.prepare('select count(*) as n from content_item where parent_id = ?').get(parent.id) as { n: number };
    expect(before.n).toBeGreaterThan(0);
    db.sqlite
      .prepare('insert or replace into content_item (id, parent_id, section, text, fields, source_kind, source_ref, locked, "order") values (?,?,?,?,?,?,?,?,?)')
      .run(parent.id, null, parent.section, parent.text, JSON.stringify(parent.fields), 'tex', parent.source.ref, 0, parent.order);
    const after = db.sqlite.prepare('select count(*) as n from content_item where parent_id = ?').get(parent.id) as { n: number };
    expect(after.n).toBe(0);
  });

  // B1-A05: GitHub/portfolio/text-file items keep their whole description in `item.text` and have no
  // child bullets, but the project layout renders only the title + child bullets. The description is
  // dropped silently (no warning), so `selectAll`/M2 selections render an empty project entry.
  it('B1-A05: description-only supplementary project items are rendered or produce a warning', async () => {
    const store = dbStore(db);
    const tex = importTex(readResumeFixture('master.tex'));
    store.upsert(tex.items);
    await services(store).github('octocat');
    const pool = store.all();
    const gh = pool.find((i) => i.source.kind === 'github')!;
    const r = render(tex.template, pool, selectAll(tex.template, pool));
    const firstLine = gh.text.split('\n')[0]!.slice(0, 20);
    expect(r.tex.includes(firstLine) || r.warnings.some((w) => w.includes(gh.id))).toBe(true);
  });

  describe.skipIf(!texEngine)('compiled', () => {
    it(
      'a pool with ingested items compiles; adding many items overflows to 2 pages and the ATS report says so',
      async () => {
        const store = dbStore(db);
        const tex = importTex(readResumeFixture('master.tex'));
        store.upsert(tex.items);
        const lines = ['# Projects', ''];
        for (let n = 1; n <= 8; n++) {
          lines.push(`## Side Project ${n}`, `Project number ${n}.`);
          for (let b = 1; b <= 3; b++) lines.push(`- Built feature ${b} of project ${n} with **TypeScript**, C# & 50% less code ~ fast_path ^ 2 {braces} $money #tag`);
          lines.push('');
        }
        await services(store).textFile('more.md', Buffer.from(lines.join('\n')));
        const pool = store.all();
        const res = await createResumeService().build(tex.template, pool, selectAll(tex.template, pool));
        expect(res.ok).toBe(true);
        if (!res.ok) return;
        expect(res.report.passed).toBe(false);
        expect(res.report.checks.find((c) => c.name === 'single_page')?.passed).toBe(false);
        // Special characters are escaped, not interpreted.
        expect(res.tex).toContain('C\\# \\& 50\\% less code');
      },
      COMPILE_TIMEOUT,
    );
  });
});
