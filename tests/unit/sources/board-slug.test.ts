import { describe, expect, it } from 'vitest';
import { detectAtsType, detectBoard } from '../../../src/main/sources/board-slug';

describe('detectBoard', () => {
  it.each([
    ['https://boards.greenhouse.io/hootsuite/jobs/8359647', 'greenhouse', 'hootsuite'],
    ['https://job-boards.greenhouse.io/ada18/jobs/5248458007', 'greenhouse', 'ada18'],
    ['https://job-boards.eu.greenhouse.io/contoso/jobs/1', 'greenhouse', 'contoso'],
    ['https://boards.greenhouse.io/embed/job_app?for=geotab&token=5422219008', 'greenhouse', 'geotab'],
    ['https://boards-api.greenhouse.io/v1/boards/Geotab/jobs?content=true', 'greenhouse', 'geotab'],
    ['http://boards.greenhouse.io/hootsuite', 'greenhouse', 'hootsuite'],
    ['https://jobs.lever.co/pointclickcare/1b2c3d4e-0000-4000-8000-000000000000', 'lever', 'pointclickcare'],
    ['https://jobs.lever.co/waveapps/abc/apply?lever-source=x', 'lever', 'waveapps'],
    ['https://jobs.eu.lever.co/contoso/abc', 'lever', 'contoso'],
    ['https://api.lever.co/v0/postings/fullscript?mode=json', 'lever', 'fullscript'],
    ['https://jobs.ashbyhq.com/wealthsimple/a3468f20-38fb-45cd-9ec7-2937b00d9815/application', 'ashby', 'wealthsimple'],
    ['https://jobs.ashbyhq.com/Cohere', 'ashby', 'cohere'],
    ['https://api.ashbyhq.com/posting-api/job-board/1password', 'ashby', '1password'],
  ])('%s -> %s/%s', (url, atsType, slug) => {
    expect(detectBoard(url)).toEqual({ atsType, slug });
  });

  it.each([
    'https://greenhouse.io.evil.example/hootsuite/jobs/1',
    'https://evilgreenhouse.io/hootsuite',
    'https://lever.co.evil.example/x',
    'https://jobs.lever.co/',
    'https://jobs.lever.co/..%2fx',
    'https://jobs.ashbyhq.com/%2e%2e%2fetc',
    'https://jobs.ashbyhq.com/.hidden',
    'https://boards.greenhouse.io/embed/job_app?token=1',
    'https://www.geotab.com/careers/?gh_jid=5422219008',
    'https://www.adzuna.ca/land/ad/4901230001',
    'javascript:alert(1)//jobs.lever.co/x',
    'ftp://jobs.lever.co/x',
    'not a url',
    '',
    'https://jobs.lever.co/' + 'a'.repeat(200),
    'https://jobs.ashbyhq.com/bad%20slug%3Cscript%3E',
  ])('rejects %s', (url) => {
    expect(detectBoard(url)).toBeNull();
  });

  it('detects Workday and other ATS types', () => {
    expect(detectAtsType('https://contoso.wd3.myworkdayjobs.com/en-US/Careers/job/Toronto/Dev_R1')).toBe('workday');
    expect(detectAtsType('https://jobs.lever.co/x/1')).toBe('lever');
    expect(detectAtsType('https://careers.contoso.example/job/1')).toBe('other');
  });
});
