import { describe, expect, it } from 'vitest';
import { expectElapsedWithin } from '../../helpers/perf';
import { CompanyCandidateSchema } from '../../../src/shared/contracts';
import { createJobBankCompanySource, csvRecords, parseJobBankCsv } from '../../../src/main/sources';
import { FakeHttpClient, fixtureText, makeCtx, respond, timeoutError } from './helpers';

const CSV_URL = 'https://open.canada.ca/data/dataset/ea639e28-c0fc-48bf-b5dd-b8899bd43072/resource/job-bank-2026-10.csv';

describe('csvRecords', () => {
  it('parses quotes, doubled quotes, embedded delimiters and newlines, CRLF and BOM', () => {
    const text = '﻿a,b,c\r\n"x, y","say ""hi""","multi\nline"\r\n\r\nlast,,\n';
    expect([...csvRecords(text, ',')]).toEqual([
      ['a', 'b', 'c'],
      ['x, y', 'say "hi"', 'multi\nline'],
      ['last', '', ''],
    ]);
  });
  it('supports tab-delimited files and an unterminated quote', () => {
    expect([...csvRecords('a\tb\n"open\tfield', '\t')]).toEqual([['a', 'b'], ['open\tfield']]);
  });
});

describe('parseJobBankCsv', () => {
  it('extracts unique employers, most frequent first, skipping placeholders', () => {
    const result = parseJobBankCsv(fixtureText('synthetic/jobbank-sample.csv'));
    expect(result.error).toBeNull();
    expect(result.rowsRead).toBe(11);
    // Confidential, empty and N/A employers.
    expect(result.rowsSkipped).toBe(3);
    expect(result.companies).toEqual([
      { name: 'Northwind Analytics', atsType: 'other', boardSlug: null },
      { name: 'Fabrikam Québec Inc.', atsType: 'other', boardSlug: null },
      { name: 'Contoso "Outdoor" Ltd.', atsType: 'other', boardSlug: null },
      { name: 'Litware Labs', atsType: 'lever', boardSlug: 'litware' },
      { name: 'Tailspin Toys Canada', atsType: 'other', boardSlug: null },
      { name: 'Adventure Works', atsType: 'other', boardSlug: null },
    ]);
    for (const c of result.companies) expect(CompanyCandidateSchema.safeParse(c).success).toBe(true);
  });

  it('accepts French / bilingual / tab-separated headers', () => {
    const fr = parseJobBankCsv("Titre\tNom de l'employeur\tVille\nCommis\tBoulangerie Ste-Foy\tQuébec\n");
    expect(fr.companies).toEqual([{ name: 'Boulangerie Ste-Foy', atsType: 'other', boardSlug: null }]);
    const semi = parseJobBankCsv('Job Title;Employer;City\nCook;Café Ottawa;Ottawa\n');
    expect(semi.companies.map((c) => c.name)).toEqual(['Café Ottawa']);
  });

  it('reports a missing employer column and an empty file', () => {
    expect(parseJobBankCsv('Title,City\nCook,Ottawa\n').error).toBe('no employer column in header');
    expect(parseJobBankCsv('').error).toBe('empty file');
  });

  it('caps input size, rows and companies', () => {
    const rows = Array.from({ length: 5000 }, (_, i) => `Job,Employer ${i},City`).join('\n');
    const csv = `Title,Employer Name,City\n${rows}\n`;
    const byRows = parseJobBankCsv(csv, { maxRows: 100 });
    expect(byRows.rowsRead).toBe(100);
    expect(byRows.truncated).toBe(true);
    const byCompanies = parseJobBankCsv(csv, { maxCompanies: 10 });
    expect(byCompanies.companies).toHaveLength(10);
    expect(byCompanies.truncated).toBe(true);
    const byChars = parseJobBankCsv(csv, { maxChars: 1000 });
    expect(byChars.truncated).toBe(true);
    expect(byChars.rowsRead).toBeLessThan(100);
    expect(byChars.companies.every((c) => /^Employer \d+$/.test(c.name))).toBe(true);
  });

  it('handles a large file in bounded time', () => {
    const row = 'Software developer,"Northwind, Analytics",Toronto,ON,21232,2026-10-02,\n';
    const csv = 'Job Title,Employer Name,City,Province,NOC,Date,Website\n' + row.repeat(200_000);
    const t0 = performance.now();
    const result = parseJobBankCsv(csv);
    expect(result.companies).toEqual([{ name: 'Northwind, Analytics', atsType: 'other', boardSlug: null }]);
    expectElapsedWithin(t0, 5000);
    // Explicit timeout (B1-05): heavy fixture, ~1-3 s idle, over Vitest's 5 s default under full parallel load.
  }, 30_000);

  it('cuts oversized fields', () => {
    const result = parseJobBankCsv(`Employer\n"${'A'.repeat(1_000_000)}"\nReal Co\n`);
    expect(result.companies.map((c) => c.name.length)).toEqual([300, 7]);
  });
});

describe('createJobBankCompanySource', () => {
  it('fetches the CSV with getText and returns candidates', async () => {
    const http = new FakeHttpClient(() => respond(fixtureText('synthetic/jobbank-sample.csv'), 200, { 'content-type': 'text/csv' }));
    const source = createJobBankCompanySource({ csvUrl: CSV_URL });
    expect(source.id).toBe('jobbank');
    const companies = await source.fetchCompanies(makeCtx(http));
    expect(http.requests).toEqual([expect.objectContaining({ method: 'getText', url: CSV_URL })]);
    expect(companies).toHaveLength(6);
  });

  it.each([
    ['404', () => respond('', 404), 'not_found'],
    ['500', () => respond('', 500), 'server'],
    ['timeout', () => Promise.reject(timeoutError()), 'timeout'],
    ['size cap', () => Promise.reject(Object.assign(new Error('response exceeds the size cap of 50 MB'), { code: 'RESPONSE_TOO_LARGE' })), 'too_large'],
    ['not text', () => respond({ json: true }), 'invalid_response'],
  ] as const)('reports %s as a structured error', async (_name, handler, kind) => {
    const http = new FakeHttpClient(handler);
    const report = await createJobBankCompanySource({ csvUrl: CSV_URL }).fetchWithReport(makeCtx(http));
    expect(report.companies).toEqual([]);
    expect(report.errors).toEqual([expect.objectContaining({ source: 'jobbank', target: 'csv', kind })]);
  });

  it.each(['http://open.canada.ca/x.csv', 'https://localhost/x.csv', 'file:///etc/passwd', 'not a url'])('refuses unsafe CSV URL %s', async (csvUrl) => {
    const http = new FakeHttpClient(() => respond(''));
    const report = await createJobBankCompanySource({ csvUrl }).fetchWithReport(makeCtx(http));
    expect(http.requests).toHaveLength(0);
    expect(report.errors[0]?.kind).toBe('invalid_input');
  });

  it('does nothing when already cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const http = new FakeHttpClient(() => respond(''));
    const report = await createJobBankCompanySource({ csvUrl: CSV_URL }).fetchWithReport(makeCtx(http, controller.signal));
    expect(http.requests).toHaveLength(0);
    expect(report.cancelled).toBe(true);
  });
});
