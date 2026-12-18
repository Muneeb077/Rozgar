import { describe, expect, it } from 'vitest';
import { MAX_JOB_AGE_DAYS, jobAgeCutoff, type Job } from '../../../src/shared/contracts';
import { applyFilter, type FilterableJob } from '../../../src/main/pipeline';

const NOW = new Date('2026-12-17T12:00:00.000Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

function job(overrides: Partial<FilterableJob> = {}): FilterableJob {
  const base: Job = {
    source: 'greenhouse',
    externalId: '1',
    url: 'https://job-boards.greenhouse.io/acme/jobs/1',
    applyUrl: 'https://job-boards.greenhouse.io/acme/jobs/1',
    applyEmail: null,
    atsType: 'greenhouse',
    companyName: 'Acme',
    boardSlug: 'acme',
    title: 'Software Developer',
    location: 'Toronto, ON',
    city: 'Toronto',
    province: 'ON',
    remote: 'unknown',
    level: 'mid',
    roleFamily: 'tech',
    lang: 'en',
    description: '',
    postedAt: null,
  };
  return { ...base, ...overrides };
}

describe('job age limit (3 months)', () => {
  it('is 90 days', () => {
    expect(MAX_JOB_AGE_DAYS).toBe(90);
    expect(jobAgeCutoff(NOW)).toBe(daysAgo(90));
  });

  it('keeps recent postings and drops postings older than 90 days', () => {
    const jobs = [
      job({ externalId: 'fresh', postedAt: daysAgo(10) }),
      job({ externalId: 'edge', postedAt: daysAgo(89) }),
      job({ externalId: 'old', postedAt: daysAgo(91) }),
      job({ externalId: 'ancient', postedAt: daysAgo(400) }),
    ];
    expect(applyFilter(jobs, {}, { now: NOW }).map((j) => j.externalId)).toEqual(['fresh', 'edge']);
  });

  it('keeps a posting with no date at all', () => {
    expect(applyFilter([job({ postedAt: null })], {}, { now: NOW })).toHaveLength(1);
  });

  it('falls back to discoveredAt when the source gives no posting date', () => {
    const jobs = [
      job({ externalId: 'new-find', postedAt: null, discoveredAt: daysAgo(5) }),
      job({ externalId: 'old-find', postedAt: null, discoveredAt: daysAgo(120) }),
      job({ externalId: 'posted-wins', postedAt: daysAgo(3), discoveredAt: daysAgo(120) }),
    ];
    expect(applyFilter(jobs, {}, { now: NOW }).map((j) => j.externalId)).toEqual(['new-find', 'posted-wins']);
  });

  it('keeps an old posting that was already applied to', () => {
    expect(applyFilter([job({ postedAt: daysAgo(200), reviewState: 'applied' })], {}, { now: NOW })).toHaveLength(1);
  });
});
