/**
 * M5 Fixer S — B5-A02 (one aggregator predicate for the classifier and the watcher) and B5-A11 (more
 * junk rules), with the B5-B03 normalisation kept.
 */
import { describe, expect, it } from 'vitest';
import { classifyCareersUrl } from '../../../src/main/sources/board-slug';
import { AGGREGATOR_HOSTS, isAggregatorHost } from '../../../src/main/sources/junk-rules';
import { isNeverFetchHost } from '../../../src/main/watcher/hosts';

describe('B5-A02: the watcher never fetches what the classifier calls an aggregator', () => {
  const hosts = [...AGGREGATOR_HOSTS, ...AGGREGATOR_HOSTS.map((h) => `www.${h}`), 'ca.indeed.com', 'indeed.co.uk', 'glassdoor.de', 'monster.de'];
  it('every aggregator host, in any case and with a trailing dot', () => {
    for (const h of hosts) {
      for (const v of [h, h.toUpperCase(), `${h}.`, `${h}..`]) {
        expect(isNeverFetchHost(v), v).toBe(true);
        expect(isAggregatorHost(v), v).toBe(true);
        expect(classifyCareersUrl(`https://${v}/jobs/acme`), v).toEqual({ mode: 'review', reason: 'job_aggregator' });
      }
    }
  });
  it('look-alikes are not aggregators', () => {
    for (const h of ['notlinkedin.com', 'eluta.ca.acme.example', 'myindeed.example', 'indeed.example.com']) {
      expect(isNeverFetchHost(h), h).toBe(false);
    }
  });
});

describe('B5-A11: junk rules', () => {
  it('more non-careers shapes go to review', () => {
    for (const url of [
      'https://acme.example/contact.html',
      'https://acme.example/Contact_Us.php',
      'https://acme.example/contact-us-2',
      'https://acme.example/privacy-policy',
      'https://acme.example/en/legal/terms',
      'https://www.jobvite.com/privacy-policy/',
      'https://sso.acme.example/',
      'https://acme.example/account/login',
      'https://aws.amazon.com/ec2/',
      'https://www.oracle.com/ca-en/cloud/',
      'https://portal.azure.com/',
    ]) {
      expect(classifyCareersUrl(url), url).toEqual({ mode: 'review', reason: 'not_a_careers_page' });
    }
  });
  it('real careers pages stay pages', () => {
    for (const url of [
      'https://acme.example/careers',
      'https://acme.example/en/careers.html',
      'https://careers-acme.icims.com/jobs/search',
      'https://loginsoft.example/careers',
      'https://www.acme.example/contactless-payments/careers',
      'https://www.oracle.com/careers/',
      'https://auth0.example/careers',
    ]) {
      expect(classifyCareersUrl(url).mode, url).toBe('page');
    }
  });
});
