import { describe, expect, it } from 'vitest';
import type { Job } from '../../../src/shared/contracts';
import { companyNameKey } from '../../../src/shared/contracts';
import { applyFilter, canonicalUrl, dedupeHash, dedupeJobs, normalizeTitle } from '../../../src/main/pipeline';
import { dedupeCompanyKey } from '../../../src/main/pipeline/dedupe';
import { createAdzunaSource, createGreenhouseSource } from '../../../src/main/sources';
import { FakeHttpClient, fixtureJson, makeCtx, respond, routes } from './helpers';

function job(overrides: Partial<Job> = {}): Job {
  return {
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
    ...overrides,
  };
}

describe('normalizeTitle / dedupeHash', () => {
  it.each([
    ['Sr. Software Engineer', 'senior software engineer'],
    ['Senior Software Engineer (Remote)', 'senior software engineer'],
    ['(Canada) Principal ML System Engineer', 'principal ml system engineer'],
    ['Backend Developer - Toronto, ON', 'backend developer'],
    ['Jr Dev [R-12345]', 'junior developer'],
    ['Développeur Full Stack', 'developpeur fullstack'],
  ])('%s -> %s', (input, expected) => expect(normalizeTitle(input)).toBe(expected));

  it('keeps meaningful qualifiers so different roles do not merge', () => {
    expect(normalizeTitle('Account Executive (French)')).not.toBe(normalizeTitle('Account Executive (German)'));
  });

  it('matches the same posting across sources and formats', () => {
    const a = job({ companyName: 'Acme, Inc.', title: 'Sr. Software Engineer', location: 'Toronto, Ontario, Canada' });
    const b = job({ source: 'adzuna', companyName: 'ACME Inc', title: 'Senior Software Engineer (Hybrid)', location: 'Toronto, Ontario' });
    expect(dedupeHash(a)).toBe(dedupeHash(b));
    expect(dedupeHash(a)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('differs by company, title or location', () => {
    const base = dedupeHash(job());
    expect(dedupeHash(job({ companyName: 'Other' }))).not.toBe(base);
    expect(dedupeHash(job({ title: 'Data Analyst' }))).not.toBe(base);
    expect(dedupeHash(job({ city: 'Ottawa' }))).not.toBe(base);
    expect(dedupeHash(job({ city: null, province: null, remote: 'remote_ca', location: 'Remote - Canada' }))).not.toBe(base);
  });
});

describe('canonicalUrl', () => {
  it.each([
    ['https://job-boards.greenhouse.io/ada18/jobs/1?gh_src=abc&utm_source=li#apply', 'https://job-boards.greenhouse.io/ada18/jobs/1'],
    ['http://WWW.Example.COM:443/careers/', 'https://example.com/careers'],
    ['https://jobs.lever.co/x/1/apply?lever-source=LinkedIn&b=2&a=1', 'https://jobs.lever.co/x/1/apply?a=1&b=2'],
    ['https://www.geotab.com/careers/?gh_jid=5422219008', 'https://geotab.com/careers?gh_jid=5422219008'],
    ['https://user:pass@example.com/x', 'https://example.com/x'],
  ])('%s -> %s', (input, expected) => expect(canonicalUrl(input)).toBe(expected));

  it.each(['javascript:alert(1)', 'mailto:a@b.c', 'not a url', 'ftp://x.y/z'])('rejects %s', (input) => {
    expect(canonicalUrl(input)).toBeNull();
  });
});

describe('dedupeJobs', () => {
  it('collapses a cross-source duplicate and keeps the board posting', async () => {
    const http = new FakeHttpClient(
      routes([
        ['boards-api.greenhouse.io', respond(fixtureJson('recorded/greenhouse-ada18.json'))],
        ['/search/1', respond(fixtureJson('synthetic/adzuna-page1.json'))],
        ['/search/2', respond({ count: 2, results: [] })],
      ]),
    );
    const ctx = makeCtx(http);
    const gh = createGreenhouseSource({ slugs: ['ada18'] });
    const az = createAdzunaSource({ appId: 'id123', appKey: 'key123456', searches: [{ what: 'account manager' }], resultsPerPage: 2 });
    const all = [
      ...(await az.fetchJobs(ctx)).map((r) => az.normalize(r)),
      ...(await gh.fetchJobs(ctx)).map((r) => gh.normalize(r)),
    ].filter((j): j is Job => j !== null);
    const { unique, duplicates } = dedupeJobs(all);
    expect(duplicates).toHaveLength(1);
    expect(duplicates[0]?.dropped.source).toBe('adzuna');
    expect(duplicates[0]?.keptAs).toMatchObject({ source: 'greenhouse', title: 'Account Manager, Ada Accelerate' });
    expect(unique).toHaveLength(all.length - 1);
    // The group's position is that of its first occurrence (the Adzuna posting came first).
    expect(unique[0]?.source).toBe('greenhouse');
  });

  it('collapses jobs with the same canonical URL even if titles differ', () => {
    const a = job({ title: 'Developer', url: 'https://jobs.lever.co/x/1?lever-source=a' });
    const b = job({ title: 'Software Developer II', url: 'https://jobs.lever.co/x/1' });
    expect(dedupeJobs([a, b]).unique).toEqual([a]);
  });
});

describe('applyFilter', () => {
  const jobs: Job[] = [
    job({ externalId: 'a', title: 'Junior Developer', level: 'junior', roleFamily: 'tech' }),
    job({ externalId: 'b', title: 'Senior Backend Engineer', level: 'senior', source: 'lever', city: 'Montréal', province: 'QC', remote: 'hybrid' }),
    job({ externalId: 'c', title: 'Développeur(se) logiciel', lang: 'fr', city: 'Montréal', province: 'QC' }),
    job({ externalId: 'd', title: 'Remote Developer', city: null, province: null, remote: 'remote_ca', companyName: 'Wealthsimple', source: 'ashby' }),
    job({ externalId: 'e', title: 'QA Analyst', lang: 'unknown', city: 'Calgary', province: 'AB', remote: 'onsite', source: 'adzuna' }),
    job({ externalId: 'f', title: 'Remote in Ontario', city: null, province: 'ON', remote: 'remote_ca' }),
  ];
  const ids = (list: Job[]) => list.map((j) => j.externalId);

  it('defaults languages to en + unknown (French skipped)', () => {
    expect(ids(applyFilter(jobs, {}))).toEqual(['a', 'b', 'd', 'e', 'f']);
    expect(ids(applyFilter(jobs, undefined))).toEqual(['a', 'b', 'd', 'e', 'f']);
  });
  it('languages can include fr, and [] means any', () => {
    expect(ids(applyFilter(jobs, { languages: ['fr'] }))).toEqual(['c']);
    expect(ids(applyFilter(jobs, { languages: [] }))).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });
  it('roleFamilies, levels, sources, remote', () => {
    expect(ids(applyFilter(jobs, { roleFamilies: ['tech'] }))).toEqual(['a', 'b', 'd', 'e', 'f']);
    expect(ids(applyFilter(jobs, { levels: ['junior', 'senior'] }))).toEqual(['a', 'b']);
    expect(ids(applyFilter(jobs, { sources: ['adzuna', 'ashby'] }))).toEqual(['d', 'e']);
    expect(ids(applyFilter(jobs, { remote: ['remote_ca'] }))).toEqual(['d', 'f']);
  });
  it('provinces and cities (accent-insensitive); country-wide remote jobs pass', () => {
    expect(ids(applyFilter(jobs, { provinces: ['QC'] }))).toEqual(['b', 'd']);
    expect(ids(applyFilter(jobs, { provinces: ['ON'] }))).toEqual(['a', 'd', 'f']);
    expect(ids(applyFilter(jobs, { cities: ['montreal'] }))).toEqual(['b', 'd']);
    expect(ids(applyFilter(jobs, { cities: ['Calgary'], remote: ['onsite'] }))).toEqual(['e']);
  });
  it('text matches title or company, case- and accent-insensitive', () => {
    expect(ids(applyFilter(jobs, { text: 'DEVELOPER' }))).toEqual(['a', 'd']);
    expect(ids(applyFilter(jobs, { text: 'wealth' }))).toEqual(['d']);
    expect(ids(applyFilter(jobs, { text: 'développeur(se)', languages: ['fr'] }))).toEqual(['c']);
  });
  it('reviewStates and minScore', () => {
    const records = jobs.map((j, i) => ({ ...j, reviewState: i % 2 === 0 ? ('new' as const) : ('skipped' as const) }));
    expect(ids(applyFilter(records, { reviewStates: ['skipped'] }))).toEqual(['b', 'd', 'f']);
    // Jobs without a review state never match a reviewStates filter.
    expect(applyFilter(jobs, { reviewStates: ['new'] })).toEqual([]);
    const scores: Record<string, number | null> = { a: 90, b: 40, d: null, e: 70, f: 75 };
    expect(ids(applyFilter(jobs, { minScore: 70 }, { getScore: (j) => scores[j.externalId] }))).toEqual(['a', 'e', 'f']);
    expect(ids(applyFilter(jobs, { minScore: 0 }))).toEqual(['a', 'b', 'd', 'e', 'f']);
    expect(applyFilter(jobs, { minScore: 1 })).toEqual([]);
  });
  it('limit and offset page the result', () => {
    expect(ids(applyFilter(jobs, { limit: 2 }))).toEqual(['a', 'b']);
    expect(ids(applyFilter(jobs, { limit: 2, offset: 2 }))).toEqual(['d', 'e']);
    expect(ids(applyFilter(jobs, { offset: 4 }))).toEqual(['f']);
  });
  it('tech only: a stored non-tech posting never matches unless it was applied to', () => {
    const sales = { ...job({ externalId: 's', title: 'Account Executive', roleFamily: 'sales' }), reviewState: 'new' as const };
    const admin = { ...job({ externalId: 't', title: 'Receptionist', roleFamily: 'admin' }), reviewState: 'applied' as const };
    expect(ids(applyFilter([sales, admin], {}))).toEqual(['t']);
    expect(ids(applyFilter([sales, admin], { roleFamilies: ['sales'] }))).toEqual([]);
  });
  it('rejects an invalid filter', () => {
    expect(() => applyFilter(jobs, { limit: 0 })).toThrow();
    expect(() => applyFilter(jobs, { bogus: true } as never)).toThrow();
  });
});

describe('B1-A03: legal suffixes in the dedupe company key', () => {
  it.each([
    'Geotab Inc.',
    'Geotab Inc',
    'Geotab, Ltd.',
    'Geotab Limited',
    'Geotab Corp.',
    'Geotab Corporation',
    'Geotab LLC',
    'Geotab LLP',
    'Geotab ULC',
    'Geotab Co.',
    'Geotab Company',
    'Geotab Ltée',
    'Geotab Ltd/Ltée',
    'Geotab Incorporated',
    'GEOTAB INC.',
  ])('%s hashes like Geotab', (name) => {
    expect(dedupeHash(job({ companyName: name }))).toBe(dedupeHash(job({ companyName: 'Geotab' })));
  });

  it('only trailing legal forms are removed, and a name that is only a legal form is kept', () => {
    expect(dedupeCompanyKey('Co-op Inc.')).toBe('co op');
    expect(dedupeCompanyKey('Limited Brands Inc')).toBe('limited brands');
    expect(dedupeCompanyKey('The Company')).toBe('the');
    expect(dedupeCompanyKey('Company')).toBe('company');
    expect(dedupeCompanyKey('Geotab Technologies Inc.')).toBe('geotab technologies');
    expect(dedupeHash(job({ companyName: 'Acme Inc.' }))).not.toBe(dedupeHash(job({ companyName: 'Acme Labs' })));
  });

  it('companyNameKey (registry contract) is unchanged', () => {
    expect(companyNameKey('Geotab Inc.')).toBe('geotab inc');
  });
});
