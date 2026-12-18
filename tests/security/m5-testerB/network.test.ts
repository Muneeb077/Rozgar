/**
 * M5 Tester B — network: SSRF, redirect chains, robots.txt, DNS rebinding, look-alike hosts,
 * LinkedIn / aggregators, per-company slug injection and allowlist growth (SECURITY §4.9).
 * Everything runs over the REAL hardened HttpClient (`createWatcherHttpClient` / `createHttpClient`)
 * with a fake transport and a fake resolver: no network.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHttpClient, createRateLimiter } from '../../../src/main/net';
import type { Resolver } from '../../../src/main/net/http';
import { createWatcherHttpClient } from '../../../src/main/watcher/client';
import { isNeverFetchHost } from '../../../src/main/watcher/hosts';
import { growFromJobs } from '../../../src/main/discovery/registry';
import { createRecruiteeSource, createWorkdaySource } from '../../../src/main/sources';
import { classifyCareersUrl, detectBoard } from '../../../src/main/sources/board-slug';
import { boardApiHost, parseWorkdaySlug, workdayBoard } from '../../../src/shared/contracts';
import { createDiscoveryRepos } from '../../../src/main/repos';
import { fakeResolver, fakeTransport, PUBLIC_IP, type FakeReply, type FakeRoute } from '../../helpers/fake-transport';
import { makeJob, openTestDb } from '../../helpers/discovery-db';
import { careersHtml, watcherEnv, type WatcherEnv } from '../../unit/m5-3/watcher-env';

let env: WatcherEnv;
beforeEach(async () => {
  env = await watcherEnv();
});
afterEach(() => env.cleanup());

const HTML = { 'content-type': 'text/html' };
const PAGE = careersHtml(['Senior Software Engineer']);

function realClient(routes: Record<string, FakeRoute | FakeReply>, resolver: Resolver & { calls?: string[] }) {
  const ft = fakeTransport(routes);
  const rateLimiter = createRateLimiter({ defaults: { capacity: 100, refillPerSecond: 100 } });
  const http = createWatcherHttpClient({ version: '0.0.0-test', transport: ft.transport, resolver, rateLimiter });
  return { http, ft };
}

const status = (id: number) => {
  const c = env.repos.companies.get(id)!;
  return [c.watchStatus, c.watchStatusReason];
};

describe('redirect chains (watcher)', () => {
  it('a same-site redirect to http: (downgrade) is never requested', async () => {
    const id = env.addPage('Down', 'https://down.example.com/careers');
    const { http, ft } = realClient(
      { 'down.example.com/careers': { status: 301, headers: { location: 'http://www.down.example.com/careers' } } },
      fakeResolver({ 'down.example.com': PUBLIC_IP, 'www.down.example.com': PUBLIC_IP }),
    );
    await env.watcher({ http }).run('manual');
    expect(ft.requests.every((r) => r.url.protocol === 'https:' && r.url.hostname === 'down.example.com')).toBe(true);
    expect(status(id)).toEqual(['needs_review', 'no_https']);
  });

  for (const [label, location] of [
    ['a non-443 port on the twin', 'https://www.port.example.com:8443/careers'],
    ['userinfo on the twin', 'https://user:pw@www.port.example.com/careers'],
    ['a trailing-dot twin', 'https://www.port.example.com./careers'],
    ['an IP literal', `https://${PUBLIC_IP}/careers`],
    ['an IDN look-alike of the twin', 'https://www.pоrt.example.com/careers'],
    ['a look-alike suffix', 'https://www.port.example.com.evil.example/careers'],
  ] as const) {
    it(`a redirect to ${label} is never requested`, async () => {
      env.addPage('Port', 'https://port.example.com/careers');
      const { http, ft } = realClient(
        { 'port.example.com/careers': { status: 302, headers: { location } } },
        fakeResolver({ 'port.example.com': PUBLIC_IP, 'www.port.example.com': PUBLIC_IP, 'www.port.example.com.evil.example': PUBLIC_IP }),
      );
      await env.watcher({ http }).run('manual');
      // Only the original page (and robots.txt files on port 443) is ever requested: never the
      // redirect target itself, a port, credentials, an IP literal or another site.
      expect(ft.requests.filter((r) => r.url.pathname !== '/robots.txt').map((r) => r.url.href)).toEqual(['https://port.example.com/careers']);
      expect(ft.requests.every((r) => r.url.port === '' && r.url.username === '' && /^(www\.)?port\.example\.com$/.test(r.url.hostname))).toBe(true);
    });
  }

  it('the www twin may redirect, but the twin cannot then bounce to a third host', async () => {
    const id = env.addPage('Bounce', 'https://bounce.example.com/careers');
    const { http, ft } = realClient(
      {
        'bounce.example.com/careers': { status: 301, headers: { location: 'https://www.bounce.example.com/careers' } },
        'www.bounce.example.com/careers': { status: 302, headers: { location: 'https://third.example.net/careers' } },
        'third.example.net/careers': { status: 200, headers: HTML, body: PAGE },
      },
      fakeResolver({ 'bounce.example.com': PUBLIC_IP, 'www.bounce.example.com': PUBLIC_IP, 'third.example.net': PUBLIC_IP }),
    );
    await env.watcher({ http }).run('manual');
    expect(ft.requests.some((r) => r.url.hostname === 'third.example.net')).toBe(false);
    expect(status(id)).toEqual(['needs_review', 'redirects_elsewhere']);
  });

  it('a redirect to LinkedIn is never followed', async () => {
    const id = env.addPage('Li', 'https://li.example.com/careers');
    const { http, ft } = realClient(
      { 'li.example.com/careers': { status: 302, headers: { location: 'https://www.linkedin.com/company/li/jobs' } } },
      fakeResolver({ 'li.example.com': PUBLIC_IP, 'www.linkedin.com': PUBLIC_IP }),
    );
    await env.watcher({ http }).run('manual');
    expect(ft.requests.some((r) => r.url.hostname.includes('linkedin'))).toBe(false);
    expect(status(id)).toEqual(['needs_review', 'redirects_elsewhere']);
  });
});

describe('robots.txt', () => {
  it('a robots.txt redirect to another host is not followed (and the page is still only fetched on its host)', async () => {
    env.addPage('Robo', 'https://robo.example.com/careers');
    const { http, ft } = realClient(
      {
        'robo.example.com/robots.txt': { status: 301, headers: { location: 'https://evil.example.net/robots.txt' } },
        'robo.example.com/careers': { status: 200, headers: HTML, body: PAGE },
      },
      fakeResolver({ 'robo.example.com': PUBLIC_IP, 'evil.example.net': PUBLIC_IP }),
    );
    await env.watcher({ http }).run('manual');
    expect(ft.requests.map((r) => r.url.hostname)).toEqual(['robo.example.com', 'robo.example.com']);
  });

  it('DNS rebinding between the robots.txt fetch and the page fetch is caught (each hop re-resolves and re-checks)', async () => {
    const id = env.addPage('Rebind', 'https://rebind2.example.com/careers');
    let n = 0;
    const resolver: Resolver = (host) => {
      n++;
      // First answer (robots.txt) public, then the attacker flips the record to loopback.
      return Promise.resolve([{ address: n === 1 ? PUBLIC_IP : '127.0.0.1', family: 4 as const }].filter(() => host === 'rebind2.example.com'));
    };
    const { http, ft } = realClient(
      { 'rebind2.example.com/robots.txt': { status: 404 }, 'rebind2.example.com/careers': { status: 200, headers: HTML, body: PAGE } },
      resolver,
    );
    await env.watcher({ http }).run('manual');
    expect(ft.requests).toHaveLength(1);
    expect(ft.requests.every((r) => r.address === PUBLIC_IP)).toBe(true);
    expect(env.watch.pages.get(id)!.lines).toBeNull();
  });

  it('a huge robots.txt is capped (the page decision still comes back) and Disallow is respected', async () => {
    const id = env.addPage('Big robots', 'https://bigrobots.example.com/careers');
    const body = 'User-agent: *\nDisallow: /careers\n' + '# filler\n'.repeat(200_000);
    const { http, ft } = realClient(
      { 'bigrobots.example.com/robots.txt': { status: 200, headers: { 'content-type': 'text/plain' }, body }, 'bigrobots.example.com/careers': { status: 200, headers: HTML, body: PAGE } },
      fakeResolver({ 'bigrobots.example.com': PUBLIC_IP }),
    );
    await env.watcher({ http }).run('manual');
    expect(ft.requests.map((r) => r.url.pathname)).toEqual(['/robots.txt']);
    expect(status(id)).toEqual(['needs_review', 'robots_disallowed']);
  });
});

describe('stored links that must never be fetched', () => {
  for (const url of [
    `https://${PUBLIC_IP}/careers`,
    'https://acme-port.example.com:8443/careers',
    'https://www.linkedin.com/company/acme/jobs',
    'https://linkedin.com./company/acme/jobs',
    'https://LNKD.IN/abc',
    'https://ca.indeed.com/cmp/acme/jobs',
    'https://jobbank.gc.ca/x',
  ]) {
    it(`${url} causes no request`, async () => {
      env.addPage('Never', url);
      const { http, ft } = realClient({}, fakeResolver({ 'acme-port.example.com': PUBLIC_IP, 'www.linkedin.com': PUBLIC_IP, 'linkedin.com': PUBLIC_IP, 'lnkd.in': PUBLIC_IP, 'ca.indeed.com': PUBLIC_IP, 'jobbank.gc.ca': PUBLIC_IP }));
      await env.watcher({ http }).run('manual');
      // At most a robots.txt on port 443 of a plain public host name; never the stored link itself.
      expect(ft.requests.filter((r) => r.url.pathname !== '/robots.txt')).toEqual([]);
      expect(ft.requests.every((r) => r.url.port === '' && r.url.hostname === 'acme-port.example.com')).toBe(true);
    });
  }

  it('isNeverFetchHost covers LinkedIn in every spelling the URL parser can produce', () => {
    for (const h of ['linkedin.com', 'www.linkedin.com', 'ca.linkedin.com', 'LINKEDIN.COM', 'linkedin.com.', 'lnkd.in']) expect(isNeverFetchHost(new URL(`https://${h}/`).hostname)).toBe(true);
    expect(isNeverFetchHost('notlinkedin.com')).toBe(false);
  });
});

describe('embedded-board suggestions are never polled without the user', () => {
  it('a page that embeds an attacker Recruitee/Workday board only gets a suggestion; nothing joins discovery', async () => {
    const id = env.addPage('Embed', 'https://embed.example.com/careers');
    const html = careersHtml(['Platform Engineer']).replace('</body>', '<iframe src="https://attacker.recruitee.com/"></iframe><a href="https://evil.wd5.myworkdayjobs.com/Ext">x</a></body>');
    const { http, ft } = realClient(
      { 'embed.example.com/careers': { status: 200, headers: HTML, body: html } },
      fakeResolver({ 'embed.example.com': PUBLIC_IP }),
    );
    await env.watcher({ http }).run('manual');
    expect(ft.requests.every((r) => r.url.hostname === 'embed.example.com')).toBe(true);
    expect(env.watch.pages.get(id)).toMatchObject({ suggestedAts: 'recruitee', suggestedSlug: 'attacker' });
    expect(env.repos.companies.listActiveBoards('recruitee')).toEqual([]);
    expect(env.repos.companies.listActiveBoards('workday')).toEqual([]);
    expect(env.repos.companies.get(id)!.watchMode).toBe('page');
  });
});

describe('per-company hosts: slug injection', () => {
  const evil = ['evil.com#', 'evil.com?', 'a/../b', 'a%2fb', '..', '%2e%2e', 'a.evil.com', 'a@b', 'xn--80ak6aa92e', 'a b', 'A', 'a.', '-a', 'a\\b', 'a\u0000'];
  it('boardApiHost(recruitee|workday) never escapes *.recruitee.com / *.wdN.myworkdayjobs.com', () => {
    for (const s of evil) {
      const r = boardApiHost('recruitee', s);
      if (r !== null) expect(r).toMatch(/^[a-z0-9][a-z0-9-]*\.recruitee\.com$/);
      for (const w of [`${s}.wd1.site`, `t.wd1.${s}`, `t.wd${s}.site`, `t.wd1.site${s}`]) {
        const h = boardApiHost('workday', w);
        if (h !== null) expect(h).toMatch(/^[a-z0-9][a-z0-9-]*\.wd[1-9][0-9]{0,2}\.myworkdayjobs\.com$/);
      }
    }
  });

  it('a Workday ref cannot smuggle path, query or fragment into the CXS URL', () => {
    for (const ref of ['Site/../../x', 'Site?x=1', 'Site#x', 'Site%2f..', 'Site\\x', '../Site']) {
      expect(parseWorkdaySlug('acme.wd1.site', ref)).toBeNull();
      expect(workdayBoard('acme', 1, ref)).toBeNull();
    }
  });

  it('detectBoard on hostile Workday / Recruitee links never yields a host outside the vendor', () => {
    const links = [
      'https://acme.wd1.myworkdayjobs.com.evil.com/Site',
      'https://acme.wd1.myworkdayjobs.com%2e.evil.com/Site',
      'https://evil.com/acme.wd1.myworkdayjobs.com/Site',
      'https://wd1.myworkdaysite.com/recruiting/evil.com%23/Site',
      'https://wd1.myworkdaysite.com/recruiting/..%2f..%2fevil/Site',
      'https://wd1.myworkdaysite.com/recruiting/acme/..%2fx',
      'https://acme.recruitee.com.evil.com/',
      'https://acme.recruitee.com@evil.com/',
      'https://evil.com\\@acme.recruitee.com/',
      'https://acme%2eevil.recruitee.com/',
    ];
    for (const l of links) {
      const b = detectBoard(l);
      if (b === null) continue;
      const host = boardApiHost(b.atsType, b.slug);
      expect(host, l).toMatch(/(^[a-z0-9-]+\.recruitee\.com$)|(^[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com$)|^(api\.smartrecruiters\.com|apply\.workable\.com|boards-api\.greenhouse\.io|api\.lever\.co|api\.ashbyhq\.com)$/);
      if (b.atsType === 'workday') expect(parseWorkdaySlug(b.slug, b.ref ?? null), l).not.toBeNull();
    }
  });

  it('adapters with an injected slug make no request at all', async () => {
    const ft = fakeTransport({});
    const http = createHttpClient({ version: '0', allowedHosts: ['api.lever.co'], transport: ft.transport, resolver: fakeResolver({}) });
    const ctx = { http, now: () => new Date(), signal: new AbortController().signal } as never;
    const boards = evil.map((slug) => ({ slug, ref: 'Site', companyName: 'X' }));
    await createRecruiteeSource({ boards, sleep: () => Promise.resolve() }).fetchWithReport(ctx);
    await createWorkdaySource({ boards: evil.map((s) => ({ slug: `${s}.wd1.site`, ref: 'Site', companyName: 'X' })), sleep: () => Promise.resolve() }).fetchWithReport(ctx);
    expect(ft.requests).toEqual([]);
  });
});

describe('allowlist growth: hosts the user never confirmed', () => {
  // B5-B02: the M5 README's network rule says a per-company host is reachable only from a company row
  // the user confirmed in an import; aggregator growth adds Recruitee / Workday boards (and so their
  // hosts) from third-party job data without any confirmation.
  it('B5-B02: an aggregator posting cannot make discovery poll an unconfirmed *.recruitee.com / *.myworkdayjobs.com host', async () => {
    const t = await openTestDb('rozgar-m5-tb-');
    try {
      const repos = createDiscoveryRepos(t.db.orm);
      const jobs = [
        makeJob({ source: 'adzuna', atsType: 'recruitee', boardSlug: 'attacker-tenant', url: 'https://attacker-tenant.recruitee.com/o/dev', applyUrl: 'https://attacker-tenant.recruitee.com/o/dev' }),
        makeJob({
          source: 'jooble',
          externalId: 'j2',
          atsType: 'workday',
          boardSlug: 'attacker.wd3.ext',
          url: 'https://attacker.wd3.myworkdayjobs.com/Ext/job/x',
          applyUrl: 'https://attacker.wd3.myworkdayjobs.com/Ext/job/x',
        }),
      ];
      growFromJobs(repos.companies, jobs, 'adzuna');
      const hosts = [
        ...repos.companies.listActiveBoards('recruitee').map((b) => boardApiHost('recruitee', b.slug)),
        ...repos.companies.listActiveBoards('workday').map((b) => boardApiHost('workday', b.slug)),
      ];
      expect(hosts).toEqual([]);
    } finally {
      t.cleanup();
    }
  });

  it('import classification: a trailing dot / port never turns an aggregator into a watched page host', () => {
    for (const u of ['https://www.linkedin.com:443/company/x', 'https://LinkedIn.COM/jobs', 'http://ca.indeed.com/x']) expect(classifyCareersUrl(u)).toEqual({ mode: 'review', reason: 'job_aggregator' });
  });

  // B5-B03: the classifier does not strip a trailing dot before its aggregator check, so the import
  // plans `linkedin.com.` as a watched page (the watcher's own never-fetch list still catches it).
  it('B5-B03: https://linkedin.com./... is classified as job_aggregator, not page', () => {
    expect(classifyCareersUrl('https://linkedin.com./company/acme/jobs')).toEqual({ mode: 'review', reason: 'job_aggregator' });
  });
});
