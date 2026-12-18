/**
 * M5-2: jobs from SmartRecruiters, Workable, Recruitee and Workday are prepare-only. Their channel is
 * never `ats_form`, and even a job of these types whose URL is a fillable host (or whose stored
 * channel says `ats_form`) never reaches the Playwright filler.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FILLABLE_ATS_TYPES, type RawJob } from '../../../src/shared/contracts';
import { isPrepareOnlyAts } from '../../../src/main/apply';
import type { BrowserHost } from '../../../src/main/apply/browser';
import { createApplyService } from '../../../src/main/apply/service';
import { channelFor } from '../../../src/main/applications/service';
import { normalizeRawJob } from '../../../src/main/sources';
import { preparedContext } from '../../helpers/apply-fixtures';
import { m52Fixture, srDetail, srPosting, wdDetail, wdPosting } from './helpers';

const NEW_TYPES = ['smartrecruiters', 'workable', 'recruitee', 'workday'] as const;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rozgar-m5-2-apply-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const raw = (source: RawJob['source'], slug: string, ref: string | null, posting: unknown, detail?: unknown): RawJob => ({
  source,
  externalId: 'x',
  boardSlug: slug,
  fetchedAt: '2026-12-08T00:00:00.000Z',
  payload: { board: { slug, ref, companyName: 'Acme', apiCompanyName: null }, posting, ...(detail === undefined ? {} : { detail }) },
});

describe('prepare-only routing of the M5 board types', () => {
  it('the new types are not fillable and are marked prepare-only', () => {
    for (const t of NEW_TYPES) {
      expect(isPrepareOnlyAts(t)).toBe(true);
      expect((FILLABLE_ATS_TYPES as readonly string[]).includes(t)).toBe(false);
    }
    for (const t of FILLABLE_ATS_TYPES) expect(isPrepareOnlyAts(t)).toBe(false);
  });

  it('jobs normalized by the new adapters get the prepare_only channel', () => {
    const workable = m52Fixture<{ jobs: unknown[] }>('workable-account.json').jobs[0];
    const recruitee = m52Fixture<{ offers: unknown[] }>('recruitee-offers.json').offers[0];
    const jobs = [
      normalizeRawJob(raw('smartrecruiters', 'acme', 'Acme', srPosting('1'), srDetail('1'))),
      normalizeRawJob(raw('workable', 'acme', null, workable)),
      normalizeRawJob(raw('recruitee', 'acme', null, recruitee)),
      normalizeRawJob(raw('workday', 'acme.wd1.careers', 'Careers', wdPosting(1), wdDetail())),
    ];
    expect(jobs.map((j) => j?.atsType)).toEqual([...NEW_TYPES]);
    for (const j of jobs) expect(channelFor({ url: j!.url, applyUrl: j!.applyUrl, applyEmail: j!.applyEmail })).toBe('prepare_only');
  });

  it('fill() never opens the browser for these types, even with a fillable URL and an ats_form channel', async () => {
    const openPage = vi.fn(() => Promise.reject(new Error('browser must not be used')));
    const browser: BrowserHost = { openPage, close: () => Promise.resolve(), channel: () => null };
    for (const atsType of NEW_TYPES) {
      const ctx = preparedContext(dir, 'https://boards.greenhouse.io/acme/jobs/123', { atsType });
      const forced = { ...ctx, application: { ...ctx.application, channel: 'ats_form' as const } };
      const openExternal = vi.fn(() => Promise.resolve({ opened: true }));
      const service = createApplyService({
        loadForFill: () => forced,
        markFilled: () => {
          throw new Error('must not mark filled');
        },
        markApplied: vi.fn(),
        onUnconfirmed: vi.fn(),
        openExternal,
        browser,
        artifactsDir: join(dir, 'artifacts'),
      });
      const r = await service.fill(forced.application.jobId);
      expect(r.outcome).toBe('prepare_only');
      expect(openExternal).toHaveBeenCalledWith('https://boards.greenhouse.io/acme/jobs/123');
    }
    expect(openPage).not.toHaveBeenCalled();
  });
});
