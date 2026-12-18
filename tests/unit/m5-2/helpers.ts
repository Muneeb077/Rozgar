/** Synthetic M5-2 board fixtures (tests/fixtures/m5-2) and generators for paged responses. No network. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DIR = fileURLToPath(new URL('../../fixtures/m5-2/', import.meta.url));

export function m52Fixture<T = unknown>(name: string): T {
  return JSON.parse(readFileSync(DIR + name, 'utf8')) as T;
}

/** A SmartRecruiters list entry in Toronto (Canada) unless overridden. */
export function srPosting(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    name: `Software Developer ${id}`,
    releasedDate: '2026-11-20T00:00:00.000Z',
    location: { city: 'Toronto', region: 'ON', country: 'ca', remote: false },
    language: { code: 'en' },
    ...over,
  };
}

/** One SmartRecruiters page: ids `p{offset+i}` up to `total`. */
export function srPage(offset: number, total: number, limit = 100): Record<string, unknown> {
  const n = Math.max(0, Math.min(limit, total - offset));
  return { offset, limit, totalFound: total, content: Array.from({ length: n }, (_, i) => srPosting(`p${offset + i}`)) };
}

export function srDetail(id: string, text = '<p>Build TypeScript services in a small team.</p>'): Record<string, unknown> {
  return {
    id,
    name: `Software Developer ${id}`,
    location: { city: 'Toronto', region: 'ON', country: 'ca' },
    jobAd: { sections: { jobDescription: { title: 'Job Description', text } } },
  };
}

/** A Workday list entry. */
export function wdPosting(n: number | string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: `Software Developer ${n}`,
    externalPath: `/job/Calgary-AB/Software-Developer-${n}_R${n}`,
    locationsText: 'Calgary, AB',
    postedOn: 'Posted Today',
    bulletFields: [`R${n}`],
    ...over,
  };
}

/** One Workday page of 20. `totalOnLaterPages` mimics tenants that only report `total` on page 1. */
export function wdPage(offset: number, total: number, totalOnLaterPages: number | null = null): Record<string, unknown> {
  const n = Math.max(0, Math.min(20, total - offset));
  return {
    total: offset === 0 || totalOnLaterPages === null ? total : totalOnLaterPages,
    jobPostings: Array.from({ length: n }, (_, i) => wdPosting(offset + i)),
    facets: [],
  };
}

export function wdDetail(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    jobPostingInfo: {
      title: 'Software Developer',
      jobDescription: '<p>Develop services with C# and Azure.</p>',
      location: 'Calgary, AB',
      startDate: '2026-12-01',
      country: { descriptor: 'Canada' },
      ...over,
    },
  };
}

/** A pacing sleep that records the requested waits and returns at once. */
export function recordingSleep(): { sleep: (ms: number) => Promise<void>; waits: number[] } {
  const waits: number[] = [];
  return {
    waits,
    sleep: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
  };
}
