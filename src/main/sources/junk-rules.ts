/**
 * Data lists for the M5 careers-link classifier (`classifyCareersUrl` in `board-slug.ts`): hosts that
 * are never watched and links that are clearly not a careers page. Plain data, so the lists can grow
 * without touching the classifier. Hosts are matched exact-suffix (`indeed.com` covers `ca.indeed.com`).
 *
 * The classifier prefers a false "review" over a false "page": the user can include a review row by
 * hand in the import preview, but a junk page that is watched silently is never noticed.
 */

/**
 * Job aggregators and job sites: never watched (no LinkedIn at all, user decision 2026-12-04).
 * `indeed.*` / `glassdoor.*` are matched on any public suffix through {@link AGGREGATOR_LABELS}.
 */
export const AGGREGATOR_HOSTS: readonly string[] = [
  'linkedin.com',
  'lnkd.in',
  'ziprecruiter.com',
  'ziprecruiter.ca',
  'monster.com',
  'monster.ca',
  'workopolis.com',
  'jobbank.gc.ca',
  'guichetemplois.gc.ca',
  'talent.com',
  'simplyhired.com',
  'simplyhired.ca',
  'eluta.ca',
  'jooble.org',
  'adzuna.ca',
  'adzuna.com',
  'careerbuilder.com',
  'careerbuilder.ca',
];

/**
 * Second-level labels that are aggregators under any public suffix: `indeed.com`, `ca.indeed.com`,
 * `indeed.co.uk`, `glassdoor.ca`, `monster.de`. Matched as a whole DNS label right before the suffix.
 */
export const AGGREGATOR_LABELS: readonly string[] = ['indeed', 'glassdoor', 'linkedin', 'ziprecruiter', 'monster', 'workopolis', 'simplyhired'];

/** B5-B03: a host as the host checks compare it: lower case, without trailing dots (`LinkedIn.COM.`). */
export function bareHost(host: string): string {
  return host.toLowerCase().replace(/\.+$/, '');
}

const hostIs = (host: string, domain: string): boolean => host === domain || host.endsWith(`.${domain}`);

/**
 * True for a job aggregator / job site host: {@link AGGREGATOR_HOSTS} (subdomains included) or an
 * {@link AGGREGATOR_LABELS} label right before a public suffix (`indeed.com`, `ca.indeed.com`,
 * `indeed.co.uk`). The one source of truth (B5-A02) for the import classifier (`job_aggregator`) and the
 * careers-page watcher's never-fetch rule. Case and trailing dots are ignored (B5-B03).
 */
export function isAggregatorHost(raw: string): boolean {
  const host = bareHost(raw);
  if (AGGREGATOR_HOSTS.some((d) => hostIs(host, d))) return true;
  const labels = host.split('.');
  // The label sits right before a public suffix: one label, or `co|com|org|net` plus a two-letter country code.
  return labels.some((label, i) => {
    if (!AGGREGATOR_LABELS.includes(label)) return false;
    const rest = labels.slice(i + 1);
    return rest.length === 1 || (rest.length === 2 && /^(co|com|org|net)$/.test(rest[0]!) && rest[1]!.length === 2);
  });
}

/**
 * Hosts that are never a company's careers page, matched exact-suffix (subdomains included):
 * Workday's own documentation and marketing (labelled `workday` in the spreadsheets), social media,
 * file hosts.
 */
export const NOT_CAREERS_HOST_SUFFIXES: readonly string[] = [
  'workday.com',
  'facebook.com',
  'instagram.com',
  'twitter.com',
  'x.com',
  'youtube.com',
  'docs.google.com',
  'drive.google.com',
  'dropbox.com',
  'wikipedia.org',
  // B5-A11: cloud providers' product and console pages (shared by unrelated "Cloud ___ Inc." rows).
  'cloud.google.com',
  'aws.amazon.com',
  'console.aws.amazon.com',
  'azure.microsoft.com',
  'portal.azure.com',
  'cloud.ibm.com',
  'cloud.oracle.com',
];

/**
 * Hosts matched exactly: the ATS vendors' own sites and search engines, whose subdomains are real
 * company boards or careers sites (`acme.recruitee.com`, `jobs.lever.co`, `careers.google.com`).
 */
export const NOT_CAREERS_EXACT_HOSTS: ReadonlySet<string> = new Set([
  'smartrecruiters.com',
  'www.smartrecruiters.com',
  'workable.com',
  'www.workable.com',
  'recruitee.com',
  'www.recruitee.com',
  'greenhouse.io',
  'www.greenhouse.io',
  'lever.co',
  'www.lever.co',
  'ashbyhq.com',
  'www.ashbyhq.com',
  'myworkdayjobs.com',
  'www.myworkdayjobs.com',
  'google.com',
  'www.google.com',
  'google.ca',
  'www.google.ca',
  'bing.com',
  'www.bing.com',
  // B5-A11: other ATS vendors' own sites (their privacy / legal / marketing pages); their company
  // subdomains (`careers-acme.icims.com`, `jobs.jobvite.com/acme`) stay pages.
  'icims.com',
  'www.icims.com',
  'jobvite.com',
  'www.jobvite.com',
  'bamboohr.com',
  'www.bamboohr.com',
  'taleo.net',
  'www.taleo.net',
  'successfactors.com',
  'www.successfactors.com',
  'ultipro.com',
  'www.ultipro.com',
  'ukg.com',
  'www.ukg.com',
]);

/**
 * B5-A11: first DNS labels of sign-in hosts (`login.acme.com`, `sso.acme.ca`): never a careers page.
 */
export const NOT_CAREERS_FIRST_LABELS: ReadonlySet<string> = new Set(['login', 'signin', 'sign-in', 'logon', 'auth', 'sso', 'idp', 'oauth']);

/** A host plus a path pattern that is not a careers page, e.g. Azure's student resources page. */
export interface HostPathRule {
  /** Exact-suffix host. */
  host: string;
  /** Tested against the lower-cased path. */
  path: RegExp;
}

export const NOT_CAREERS_HOST_PATHS: readonly HostPathRule[] = [
  // `azure.microsoft.com/en-ca/resources/students/`: shared by unrelated "Azure ___ Ltd." companies.
  { host: 'azure.microsoft.com', path: /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?resources(?:\/|$)/ },
  // B5-A11: Oracle Cloud product pages.
  { host: 'oracle.com', path: /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?cloud(?:\/|$)/ },
];

/**
 * Path segments (whole segments, case-insensitive) that mark a page as not a careers page. Careers
 * pages that sit under such a segment (`/news/careers`) are rare enough that review is the better default.
 */
export const NOT_CAREERS_SEGMENTS: ReadonlySet<string> = new Set([
  'blog',
  'blogs',
  'case-study',
  'case-studies',
  'casestudy',
  'job-search-tips',
  'resources',
  'contact',
  'contact-us',
  'contactus',
  'news',
  'press',
  'press-release',
  'press-releases',
  'newsroom',
  // B5-A11: legal and privacy pages (an ATS vendor's or the company's own).
  'legal',
  'privacy',
  'privacy-policy',
  'privacy-notice',
  'privacy-notice-website',
  'terms',
  'terms-of-use',
  'terms-of-service',
  'cookie-policy',
  // B5-A11: sign-in pages.
  'login',
  'log-in',
  'signin',
  'sign-in',
  'logon',
  'sso',
  'oauth',
]);

/** File extensions of downloads, never a careers page. */
export const NOT_CAREERS_EXTENSIONS: ReadonlySet<string> = new Set([
  'xlsx',
  'xls',
  'xlsm',
  'csv',
  'tsv',
  'pdf',
  'doc',
  'docx',
  'ppt',
  'pptx',
  'zip',
  'rar',
  '7z',
  'gz',
  'jpg',
  'jpeg',
  'png',
  'gif',
  'svg',
  'mp4',
  'mov',
  // Scripts and styles (a scraper that picked up an asset URL of an ATS page).
  'js',
  'css',
]);
