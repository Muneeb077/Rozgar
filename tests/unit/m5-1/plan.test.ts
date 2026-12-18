/** M5-1 classify + dedupe plan (pure): boards, pages, shared links, review rows, off rows and the preview counts. */
import { describe, expect, it } from 'vitest';
import { companyNameKey } from '../../../src/shared/contracts';
import type { ImportRow } from '../../../src/main/watchlist/import/parse';
import { pageKey, planImport, previewOf, type RegistryLookup } from '../../../src/main/watchlist/import/plan';

let n = 0;
function r(name: string, careers: string | null, extra: Partial<ImportRow> = {}): ImportRow {
  return {
    index: n++,
    sheet: 'All',
    name,
    nameKey: companyNameKey(name),
    province: 'ON',
    city: null,
    careers,
    website: null,
    linkType: null,
    techJobs: null,
    off: false,
    ...extra,
  };
}
const rows = (...list: ImportRow[]) => list.map((x, i) => ({ ...x, index: i }));
const none: RegistryLookup = { board: () => null, page: () => null, employer: () => null };

describe('pageKey', () => {
  it('normalizes host, www, trailing slash, fragment, tracking params and scheme', () => {
    const k = pageKey('https://www.Example.com/Careers/?utm_source=x&b=2&a=1#top');
    expect(k).toBe('example.com/Careers?a=1&b=2');
    expect(pageKey('http://example.com/Careers?b=2&a=1&gclid=z')).toBe(k);
    expect(pageKey('not a url')).toBeNull();
  });
});

describe('planImport', () => {
  it('dedupes boards on (ats, slug) and names the board by the name closest to the slug', () => {
    const plan = planImport(
      rows(
        r('Northwind Holdings Ltd.', 'https://boards.greenhouse.io/contoso'),
        r('CONTOSO INC.', 'https://job-boards.greenhouse.io/contoso/jobs/1', { province: null, city: 'Ottawa' }),
        r('Contoso Subsidiary', 'https://boards.greenhouse.io/contoso'),
        r('Acme', 'https://acme.wd3.myworkdayjobs.com/en-US/Acme_Careers'),
        r('Acme Canada', 'https://acme.wd3.myworkdayjobs.com/Acme_Careers/job/1'),
      ),
    );
    expect(plan.boards).toHaveLength(2);
    const contoso = plan.boards.find((b) => b.boardSlug === 'contoso')!;
    expect(contoso.name).toBe('CONTOSO INC.');
    expect(contoso.province).toBe('ON');
    expect(contoso.city).toBe('Ottawa');
    expect(contoso.rows).toHaveLength(3);
    const acme = plan.boards.find((b) => b.atsType === 'workday')!;
    expect(acme).toMatchObject({ name: 'Acme', boardSlug: 'acme.wd3.acme_careers', boardRef: 'Acme_Careers' });
    expect(plan.duplicates).toBe(3);
  });

  it('dedupes pages on the normalized URL; a second page of the same name is a duplicate', () => {
    const plan = planImport(
      rows(
        r('Example Software Inc.', 'https://www.example-software.example/careers/'),
        r('Example Software Inc.', 'http://example-software.example/careers?utm_medium=x'),
        r('Example Software Inc.', 'https://example-software.example/jobs'),
        r('Other Co', 'https://other.example/careers'),
      ),
    );
    expect(plan.pages.map((p) => [p.name, p.careersUrl])).toEqual([
      ['Example Software Inc.', 'https://www.example-software.example/careers/'],
      ['Other Co', 'https://other.example/careers'],
    ]);
    expect(plan.duplicates).toBe(2);
  });

  it('sends a page shared by 3+ different names to review; two names share one page', () => {
    const plan = planImport(
      rows(
        r('Azure Developments Ltd.', 'https://shared.example/students/'),
        r('Azure Holdings Inc.', 'https://shared.example/students/'),
        r('Azure Trading Ltd.', 'https://shared.example/students'),
        r('Parent Co', 'https://parent.example/careers'),
        r('Unrelated Subsidiary Ltd.', 'https://parent.example/careers'),
      ),
    );
    expect(plan.review.map((x) => [x.name, x.reason])).toEqual([
      ['Azure Developments Ltd.', 'shared_link'],
      ['Azure Holdings Inc.', 'shared_link'],
      ['Azure Trading Ltd.', 'shared_link'],
    ]);
    expect(plan.pages.map((p) => p.name)).toEqual(['Parent Co']);
  });

  it('keeps subsidiaries named after the URL brand as one page (the shortest name)', () => {
    const plan = planImport(
      rows(
        r('NORTHWIND ENERGY SERVICES INC.', 'https://www.northwind.example/careers'),
        r('Northwind Inc.', 'https://www.northwind.example/careers'),
        r('NORTHWIND HOLDINGS LTD.', 'https://www.northwind.example/careers'),
        r('FABRIKAM WEST LTD.', 'https://jobs.ats-host.example/en-CA/Fabrikam/PORTAL'),
        r('Fabrikam Ltd.', 'https://jobs.ats-host.example/en-CA/Fabrikam/PORTAL'),
        r('FABRIKAM EAST INC.', 'https://jobs.ats-host.example/en-CA/Fabrikam/PORTAL'),
      ),
    );
    expect(plan.review).toEqual([]);
    expect(plan.pages.map((p) => p.name)).toEqual(['Northwind Inc.', 'Fabrikam Ltd.']);
    expect(plan.duplicates).toBe(4);
  });

  it('rows without a careers link use the website, in review (no_link)', () => {
    const plan = planImport(rows(r('Website Only Co', null, { website: 'http://website-only.example' }), r('Nothing Co', null)));
    expect(plan.review.map((x) => [x.name, x.reason, x.careersUrl, x.rawUrl])).toEqual([
      ['Website Only Co', 'no_link', 'https://website-only.example/', 'http://website-only.example'],
      ['Nothing Co', 'no_link', null, null],
    ]);
  });

  it('review rows for junk and aggregators keep the raw link for display', () => {
    const plan = planImport(rows(r('Junk Co', 'https://junk.example/contact'), r('Agg Co', 'https://ca.indeed.com/cmp/agg')));
    expect(plan.review.map((x) => [x.reason, x.rawUrl])).toEqual([
      ['not_a_careers_page', 'https://junk.example/contact'],
      ['job_aggregator', 'https://ca.indeed.com/cmp/agg'],
    ]);
  });

  it('an entry is off only when all its rows are off', () => {
    const plan = planImport(
      rows(
        r('Off Co', 'https://off.example/careers', { off: true }),
        r('Mixed Co', 'https://jobs.lever.co/mixed', { off: true }),
        r('Mixed Co', 'https://jobs.lever.co/mixed'),
      ),
    );
    expect(plan.pages[0]!.off).toBe(true);
    expect(plan.boards[0]!.off).toBe(false);
  });
});

describe('previewOf', () => {
  it('counts boards per ATS, pages, review, off, duplicates and already-known entries', () => {
    const plan = planImport(
      rows(
        r('Gh Co', 'https://boards.greenhouse.io/ghco'),
        r('Sr Co', 'https://jobs.smartrecruiters.com/SrCo'),
        r('Wk Co', 'https://apply.workable.com/wkco/'),
        r('Rc Co', 'https://rcco.recruitee.com/'),
        r('Wd Co', 'https://wdco.wd1.myworkdayjobs.com/Ext'),
        r('Page Co', 'https://page.example/careers'),
        r('Off Co', 'https://offco.example/careers', { off: true }),
        r('Junk Co', 'https://junk.example/blog/x'),
        r('Gh Co', 'https://boards.greenhouse.io/ghco'),
      ),
    );
    const lookup: RegistryLookup = { board: (a, s) => (a === 'greenhouse' && s === 'ghco' ? 1 : null), page: (k) => (k === 'page.example/careers' ? 2 : null), employer: () => null };
    const p = previewOf(plan, lookup);
    expect(p.counts).toEqual({
      board: { greenhouse: 1, lever: 0, ashby: 0, workday: 1, other: 0, smartrecruiters: 1, workable: 1, recruitee: 1 },
      page: 2,
      needsReview: 1,
      off: 1,
      duplicates: 1,
      alreadyKnown: 2,
    });
    expect(p.offSample).toEqual([{ rowId: 6, name: 'Off Co', province: 'ON', url: 'https://offco.example/careers' }]);
    expect(p.reviewRows).toEqual([{ rowId: 0, name: 'Junk Co', province: 'ON', url: 'https://junk.example/blog/x', reason: 'not_a_careers_page', plannedMode: 'page', plannedAts: 'other' }]);
    expect(previewOf(plan, none).counts.alreadyKnown).toBe(0);
  });
});
