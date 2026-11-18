/**
 * M1 tester A — performance sanity (not a benchmark): 5,000 postings through normalize + dedupe + filter,
 * 2,000 tracker rows, a large merge. Budgets are generous (10x what this Mac needs) so they only catch
 * pathological (quadratic, regex) behaviour.
 */
import ExcelJS from 'exceljs';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { expectDurationWithin } from '../../helpers/perf';
import type { ContentItem, RawJob } from '../../../src/shared/contracts';
import { applyFilter, dedupeJobs } from '../../../src/main/pipeline';
import { normalizeRawJob } from '../../../src/main/sources';
import { createTrackerService } from '../../../src/main/tracker';
import { mergeSupplementary } from '../../../src/main/ingest';
import { tempDir } from '../../helpers/security-core';

const CITIES = ['Toronto, ON', 'Vancouver, British Columbia', 'Montréal (Hybrid)', 'Remote - Canada', 'Calgary, AB', 'Remote, US', 'CA-ON-Ottawa', 'Halifax, Nova Scotia'];
const TITLES = ['Senior Software Engineer', 'Développeur Full Stack', 'Account Executive', 'Administrative Assistant', 'Data Analyst II', 'Software Engineering Intern'];
const BODY = '<p>We are looking for a developer to join our team.</p><ul><li>Build APIs</li><li>Work with the product team</li></ul><script>alert(1)</script>'.repeat(20);

function raws(n: number): RawJob[] {
  const out: RawJob[] = [];
  for (let i = 0; i < n; i++) {
    const slug = `co${i % 200}`;
    out.push({
      source: 'greenhouse',
      externalId: String(i),
      boardSlug: slug,
      fetchedAt: '2026-11-10T12:00:00.000Z',
      payload: {
        board: { slug, companyName: `Company ${i % 200}` },
        posting: {
          id: i,
          title: TITLES[i % TITLES.length],
          absolute_url: `https://job-boards.greenhouse.io/${slug}/jobs/${i}`,
          location: { name: CITIES[i % CITIES.length] },
          content: BODY,
          first_published: '2026-11-01T00:00:00Z',
        },
      },
    });
  }
  return out;
}

describe('performance sanity', () => {
  it('5,000 postings: normalize + dedupe + filter in well under 10 s', () => {
    const t0 = performance.now();
    const jobs = raws(5000).map(normalizeRawJob).filter((j) => j !== null);
    const t1 = performance.now();
    const { unique } = dedupeJobs(jobs);
    const t2 = performance.now();
    const filtered = applyFilter(unique, { roleFamilies: ['tech'], provinces: ['ON', 'QC'], text: 'engineer' });
    const t3 = performance.now();
    console.info(`[perf] normalize ${(t1 - t0).toFixed(0)} ms, dedupe ${(t2 - t1).toFixed(0)} ms, filter ${(t3 - t2).toFixed(0)} ms; ${jobs.length} jobs, ${unique.length} unique, ${filtered.length} filtered`);
    expect(jobs.length).toBeGreaterThan(4000);
    expectDurationWithin(t3 - t0, 10_000);
  }, 60_000);

  it('2,000 tracker rows: one append and a read back stay fast', async () => {
    // Measured once by tester A: 2,000 sequential appends took ~94 s in total (~47 ms each; every
    // append rewrites the workbook). Here the first 1,999 rows are seeded with one ExcelJS write.
    const tmp = tempDir('rozgar-ta-perf-');
    try {
      const svc = createTrackerService({ getFolder: () => tmp.dir, sleep: () => Promise.resolve(), retryDelaysMs: [0] });
      expect((await svc.ensureWorkbook()).ok).toBe(true);
      const file = join(tmp.dir, 'Tracker.xlsx');
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(readFileSync(file) as unknown as ExcelJS.Buffer);
      const ws = wb.worksheets[0]!;
      for (let i = 1; i < 2000; i++) {
        ws.addRow(['2026-11-10', `Company ${i}`, 'Software Developer', `https://jobs.lever.co/acme/${i}`, 'Build things. '.repeat(200), 'Applied', `RZ-${i}`]);
      }
      writeFileSync(file, Buffer.from(await wb.xlsx.writeBuffer()));
      const t0 = performance.now();
      const r = await svc.appendApplied({
        rozgarId: 'RZ-2000',
        appliedAt: '2026-11-10',
        company: 'Company 2000',
        position: 'Software Developer',
        jobLink: 'https://jobs.lever.co/acme/2000',
        jobDescription: 'Build things. '.repeat(200),
      });
      const t1 = performance.now();
      const read = await svc.readStatuses();
      const t2 = performance.now();
      console.info(`[perf] tracker @2000 rows: append ${(t1 - t0).toFixed(0)} ms, read ${(t2 - t1).toFixed(0)} ms`);
      expect(r.ok && r.value.appended).toBe(true);
      expect(read.ok && read.value.statuses.size).toBe(2000);
      expectDurationWithin(t1 - t0, 5_000, 'append');
      expectDurationWithin(t2 - t1, 5_000, 'read');
    } finally {
      tmp.cleanup();
    }
  }, 120_000);

  it('merging 1,000 candidates into a 2,000-item pool is fast', () => {
    const item = (id: string, kind: ContentItem['source']['kind'], title: string, text: string): ContentItem => ({
      id, parentId: null, section: 'project', text, fields: { title }, source: { kind, ref: 'r' }, locked: false, pinned: false, order: 0,
    });
    const pool = Array.from({ length: 2000 }, (_, i) => item(`tex-${i}`, 'tex', `Project ${i}`, `Built system number ${i} with tools ${i % 37} and more words ${i % 11}`));
    const incoming = Array.from({ length: 1000 }, (_, i) => item(`gh-u-${i}`, 'github', `repo-${i}`, `Repository ${i} does thing ${i % 13} for users ${i % 7}`));
    const t0 = performance.now();
    const out = mergeSupplementary(pool, incoming);
    const ms = performance.now() - t0;
    console.info(`[perf] merge 1000 into 2000: ${ms.toFixed(0)} ms`);
    expect(out.result.added).toBe(1000);
    expectDurationWithin(ms, 10_000);
  }, 60_000);
});
