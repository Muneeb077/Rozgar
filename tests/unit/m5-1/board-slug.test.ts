/**
 * M5-1: `detectBoard` for all seven API boards and `classifyCareersUrl` (board / page / review), incl.
 * hostile URLs. Every company and URL here is invented.
 */
import { describe, expect, it } from 'vitest';
import { classifyCareersUrl, detectAtsType, detectBoard } from '../../../src/main/sources/board-slug';
import { boardApiHost } from '../../../src/shared/contracts';

describe('detectBoard: new API boards', () => {
  it.each([
    // SmartRecruiters: company identifier, original case kept in `ref`.
    ['https://jobs.smartrecruiters.com/ExampleCo1', 'smartrecruiters', 'exampleco1', 'ExampleCo1'],
    ['https://jobs.smartrecruiters.com/ExampleCo1/743999-senior-developer', 'smartrecruiters', 'exampleco1', 'ExampleCo1'],
    ['https://careers.smartrecruiters.com/AcmeWidgets', 'smartrecruiters', 'acmewidgets', 'AcmeWidgets'],
    ['https://jobs.smartrecruiters.com/oneclick-ui/company/BantamCo1/job/123456?lang=en', 'smartrecruiters', 'bantamco1', 'BantamCo1'],
    ['https://api.smartrecruiters.com/v1/companies/Example_Corp/postings', 'smartrecruiters', 'example_corp', 'Example_Corp'],
    // Workable: account.
    ['https://apply.workable.com/acme-labs/', 'workable', 'acme-labs', undefined],
    ['https://apply.workable.com/acme-labs/j/ABCDEF1234/', 'workable', 'acme-labs', undefined],
    ['https://centralco.workable.com/j/ABC123', 'workable', 'centralco', undefined],
    ['https://Acme.workable.com/', 'workable', 'acme', undefined],
    // Recruitee: subdomain.
    ['https://examplefirm.recruitee.com/', 'recruitee', 'examplefirm', undefined],
    ['https://examplefirm.recruitee.com/o/backend-developer', 'recruitee', 'examplefirm', undefined],
    // Workday: tenant.wdN.site (site original case in `ref`), locale skipped.
    ['https://examplegas.wd3.myworkdayjobs.com/ExampleGas', 'workday', 'examplegas.wd3.examplegas', 'ExampleGas'],
    ['https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Toronto/Dev_R1', 'workday', 'acme.wd5.careers', 'Careers'],
    ['https://acme.wd1.myworkdayjobs.com/fr_CA/External_Site', 'workday', 'acme.wd1.external_site', 'External_Site'],
    ['http://acme.wd12.myworkdayjobs.com/Careers/', 'workday', 'acme.wd12.careers', 'Careers'],
    ['https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/Careers/jobs', 'workday', 'acme.wd3.careers', 'Careers'],
    ['https://wd3.myworkdaysite.com/en-US/recruiting/acme/Careers', 'workday', 'acme.wd3.careers', 'Careers'],
  ])('%s -> %s/%s', (url, atsType, slug, ref) => {
    expect(detectBoard(url)).toEqual(ref === undefined ? { atsType, slug } : { atsType, slug, ref });
  });

  it('every detected board has an API host built from its slug', () => {
    for (const url of ['https://examplefirm.recruitee.com/', 'https://acme.wd5.myworkdayjobs.com/Careers', 'https://apply.workable.com/acme-labs/', 'https://jobs.smartrecruiters.com/ExampleCo1']) {
      const b = detectBoard(url)!;
      expect(boardApiHost(b.atsType, b.slug)).not.toBeNull();
    }
    expect(boardApiHost('workday', detectBoard('https://acme.wd5.myworkdayjobs.com/Careers')!.slug)).toBe('acme.wd5.myworkdayjobs.com');
  });

  it('keeps the old three working', () => {
    expect(detectBoard('https://boards.greenhouse.io/exampleco/jobs/1')).toEqual({ atsType: 'greenhouse', slug: 'exampleco' });
    expect(detectBoard('https://jobs.lever.co/exampleco')).toEqual({ atsType: 'lever', slug: 'exampleco' });
    expect(detectBoard('https://jobs.ashbyhq.com/ExampleCo')).toEqual({ atsType: 'ashby', slug: 'exampleco' });
    expect(detectAtsType('https://acme.wd3.myworkdayjobs.com/x')).toBe('workday');
    expect(detectAtsType('https://acme.myworkdayjobs.com/x')).toBe('workday');
    expect(detectAtsType('https://jobs.smartrecruiters.com/ExampleCo1')).toBe('smartrecruiters');
  });

  it.each([
    // Workday look-alikes and Workday's own sites.
    'https://doc.workday.com/workday-education/en-us/course-manuals/talent.html',
    'https://www.workday.com/en-us/company/careers.html',
    'https://acme.wd3.myworkdayjobs.com.evil.example/Careers',
    'https://acme.wd3.myworkdayjobs.com/',
    'https://acme.wd3.myworkdayjobs.com/en-US',
    'https://acme.myworkdayjobs.com/Careers',
    'https://acme.wd0.myworkdayjobs.com/Careers',
    'https://a.b.wd3.myworkdayjobs.com/Careers',
    'https://acme.wd3.myworkdayjobs.com/..%2F..%2Fadmin',
    'https://acme.wd3.myworkdayjobs.com/%3Cscript%3E',
    // Recruitee / Workable / SmartRecruiters look-alikes.
    'https://evil-recruitee.com/',
    'https://recruitee.com.evil.example/',
    'https://www.recruitee.com/',
    'https://a.b.recruitee.com/',
    'https://www.workable.com/',
    'https://apply.workable.com/',
    'https://apply.workable.com/j/ABCDEF1234',
    'https://workable.com.evil.example/acme',
    'https://www.smartrecruiters.com/ExampleCo1',
    'https://jobs.smartrecruiters.com/',
    'https://jobs.smartrecruiters.com/oneclick-ui/job/1',
    'https://jobs.smartrecruiters.com.evil.example/ExampleCo1',
    // Schemes, credentials, IPs, IDN, size.
    'javascript:alert(1)//jobs.smartrecruiters.com/X',
    'file:///etc/passwd',
    'data:text/html,<a href="https://jobs.lever.co/x">',
    'https://user:pass@jobs.lever.co/exampleco',
    'https://user@acme.recruitee.com/',
    'https://127.0.0.1/ExampleCo',
    'https://[::1]/x',
    'https://jobs.lеver.co/exampleco', // Cyrillic "е"
    'https://acme.wd3.myworkdayjobs.com/' + 'A'.repeat(5000),
    'https://jobs.smartrecruiters.com/' + 'a'.repeat(5000),
  ])('rejects %s', (url) => {
    expect(detectBoard(url)).toBeNull();
  });
});

describe('classifyCareersUrl', () => {
  it('plans API boards in board mode with the identity', () => {
    expect(classifyCareersUrl('https://acme.wd5.myworkdayjobs.com/en-US/Careers', 'workday')).toEqual({
      mode: 'board',
      atsType: 'workday',
      boardSlug: 'acme.wd5.careers',
      boardRef: 'Careers',
    });
    expect(classifyCareersUrl('https://boards.greenhouse.io/exampleco', 'careers_page')).toEqual({ mode: 'board', atsType: 'greenhouse', boardSlug: 'exampleco', boardRef: null });
    expect(classifyCareersUrl('  https://jobs.smartrecruiters.com/oneclick-ui/company/BantamCo1/job/9  ', null)).toMatchObject({ mode: 'board', boardRef: 'BantamCo1' });
  });

  it('plans other links as pages, upgrading http to https and dropping the fragment', () => {
    expect(classifyCareersUrl('http://www.example.com/careers#open', 'careers_page')).toEqual({ mode: 'page', url: 'https://www.example.com/careers' });
    expect(classifyCareersUrl('https://acme.icims.com/jobs', 'icims')).toEqual({ mode: 'page', url: 'https://acme.icims.com/jobs' });
    expect(classifyCareersUrl('www.example.org/jobs', null)).toEqual({ mode: 'page', url: 'https://www.example.org/jobs' });
  });

  it('never trusts the Link Type hint', () => {
    expect(classifyCareersUrl('https://doc.workday.com/course-manuals/x.html', 'workday')).toEqual({ mode: 'review', reason: 'not_a_careers_page' });
    expect(classifyCareersUrl('https://www.example.com/careers', 'greenhouse')).toEqual({ mode: 'page', url: 'https://www.example.com/careers' });
  });

  it.each([
    [null, 'no_link'],
    ['', 'no_link'],
    ['   ', 'no_link'],
    ['N/A', 'no_link'],
    ['not a url', 'no_link'],
    ['javascript:alert(1)', 'no_link'],
    ['file:///Users/someone/careers.html', 'no_link'],
    ['data:text/html,hi', 'no_link'],
    ['ftp://example.com/careers', 'no_link'],
    ['https://user:pw@example.com/careers', 'no_link'],
    ['https://8.8.8.8/careers', 'no_link'],
    ['https://192.168.1.10/careers', 'no_link'],
    ['https://[2001:4860:4860::8888]/careers', 'no_link'],
    ['https://localhost/careers', 'no_link'],
    ['https://intranet/careers', 'no_link'],
    ['https://printer.local/careers', 'no_link'],
    ['https://example.com/' + 'a'.repeat(5000), 'no_link'],
    ['https://www.linkedin.com/company/example/jobs', 'job_aggregator'],
    ['https://ca.linkedin.com/jobs/view/1', 'job_aggregator'],
    ['https://ca.indeed.com/cmp/Example/jobs', 'job_aggregator'],
    ['https://www.indeed.co.uk/viewjob?jk=1', 'job_aggregator'],
    ['https://www.glassdoor.ca/Jobs/Example-Jobs-E1.htm', 'job_aggregator'],
    ['https://www.ziprecruiter.com/c/Example/Jobs', 'job_aggregator'],
    ['https://www.monster.ca/jobs', 'job_aggregator'],
    ['https://www.workopolis.com/jobsearch', 'job_aggregator'],
    ['https://www.jobbank.gc.ca/jobsearch/jobposting/1', 'job_aggregator'],
    ['https://ca.talent.com/view?id=1', 'job_aggregator'],
    ['https://www.simplyhired.ca/job/1', 'job_aggregator'],
    ['https://doc.workday.com/workday-education/en-us/course-manuals/x.html', 'not_a_careers_page'],
    ['https://www.workday.com/en-us/company/careers.html', 'not_a_careers_page'],
    ['https://azure.microsoft.com/en-ca/resources/students/', 'not_a_careers_page'],
    ['https://azure.microsoft.com/resources/', 'not_a_careers_page'],
    ['https://example.com/job-search-tips/', 'not_a_careers_page'],
    ['https://example.com/case-study/great-jobs', 'not_a_careers_page'],
    ['https://example.com/contact', 'not_a_careers_page'],
    ['https://example.com/en/contact-us/', 'not_a_careers_page'],
    ['https://example.com/blog/we-are-hiring', 'not_a_careers_page'],
    ['https://example.com/blogs/careers', 'not_a_careers_page'],
    ['https://example.com/news/2026/hiring', 'not_a_careers_page'],
    ['https://example.com/press/careers', 'not_a_careers_page'],
    ['https://example.com/resources/careers', 'not_a_careers_page'],
    ['https://example.com/assets/Openings.xlsx', 'not_a_careers_page'],
    ['https://example.com/files/jobs.PDF', 'not_a_careers_page'],
    ['https://example.com/jobs.docx', 'not_a_careers_page'],
    ['https://example.com/jobs.csv', 'not_a_careers_page'],
    ['https://example.com/a.zip', 'not_a_careers_page'],
    ['https://cdn.example.com/lib/jquery.js', 'not_a_careers_page'],
    ['https://www.smartrecruiters.com/', 'not_a_careers_page'],
    ['https://www.google.com/search?q=example+careers', 'not_a_careers_page'],
  ])('review: %s -> %s', (url, reason) => {
    expect(classifyCareersUrl(url)).toEqual({ mode: 'review', reason });
  });

  it('keeps careers pages that only look a bit like junk', () => {
    expect(classifyCareersUrl('https://careers.google.com/jobs/')).toMatchObject({ mode: 'page' });
    expect(classifyCareersUrl('https://example.com/contact-center-careers')).toMatchObject({ mode: 'page' });
    expect(classifyCareersUrl('https://www.monsterenergy.com/careers')).toMatchObject({ mode: 'page' });
    expect(classifyCareersUrl('https://example.com/careers.html')).toMatchObject({ mode: 'page' });
  });

  it('IDN look-alikes are never boards (at most a page on their own host)', () => {
    const r = classifyCareersUrl('https://jobs.lеver.co/exampleco');
    expect(r.mode).not.toBe('board');
    const s = classifyCareersUrl('https://ехample.wd3.myworkdayjobs.com/Careers');
    expect(s.mode).not.toBe('board');
  });

  it('stays fast on a 5,000-char URL', () => {
    const t0 = performance.now();
    for (let i = 0; i < 200; i++) classifyCareersUrl('https://example.com/' + 'a/'.repeat(2500));
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});
