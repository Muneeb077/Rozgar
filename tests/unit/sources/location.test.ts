import { describe, expect, it } from 'vitest';
import { expectElapsedWithin } from '../../helpers/perf';
import { parseLocation, type LocationHints, type ParsedLocation } from '../../../src/main/pipeline/location';

type Case = [input: string | string[], expected: Partial<ParsedLocation>, hints?: LocationHints];

const kept: Case[] = [
  ['Toronto, ON', { canada: 'yes', city: 'Toronto', province: 'ON', remote: 'unknown' }],
  ['Toronto, Ontario', { city: 'Toronto', province: 'ON' }],
  ['Toronto, Ontario, Canada', { city: 'Toronto', province: 'ON' }],
  ['Vancouver, British Columbia', { city: 'Vancouver', province: 'BC' }],
  ['Vancouver, BC, Toronto, ON', { city: 'Vancouver', province: 'BC' }],
  ['Montréal (Hybrid)', { city: 'Montréal', province: 'QC', remote: 'hybrid' }],
  ['Montreal, QC', { city: 'Montréal', province: 'QC' }],
  ['Montréal, Québec', { city: 'Montréal', province: 'QC' }],
  ['Québec City, QC', { city: 'Québec', province: 'QC' }],
  ['Remote - Canada', { canada: 'yes', city: null, province: null, remote: 'remote_ca' }],
  ['Remote (Canada)', { remote: 'remote_ca' }],
  ['Canada Remote', { remote: 'remote_ca' }],
  ['Remote-Canada', { remote: 'remote_ca' }],
  ['Remote, Canada', { remote: 'remote_ca' }],
  ['Télétravail - Canada', { remote: 'remote_ca' }],
  ['Remote - Canada, USA', { canada: 'yes', remote: 'remote_ca' }],
  ['Remote (United States | Canada)', { canada: 'yes', remote: 'remote_ca' }],
  ['Remote - Ontario', { province: 'ON', remote: 'remote_ca' }],
  ['Remote or Mississauga', { city: 'Mississauga', province: 'ON', remote: 'remote_ca' }],
  ['Mississauga/Toronto/Kitchener/Waterloo/Cambridge', { city: 'Mississauga', province: 'ON' }],
  ['Oakville, Ontario - Canada; Remote - Canada; Toronto, Ontario - Canada', { city: 'Oakville', province: 'ON', remote: 'remote_ca' }],
  ['Burnaby, British Columbia - Canada; Oakville, Ontario - Canada', { city: 'Burnaby', province: 'BC' }],
  ['British Columbia, Ontario, Alberta, Nova Scotia, New Brunswick', { city: null, province: 'BC' }],
  ['Alberta, British Columbia', { province: 'AB' }],
  ['Calgary', { city: 'Calgary', province: 'AB' }],
  ['Halifax, Nova Scotia', { city: 'Halifax', province: 'NS' }],
  ["St. John's, NL", { city: "St. John's", province: 'NL' }],
  ['Moose Jaw, SK', { city: 'Moose Jaw', province: 'SK' }],
  ['Saint-Laurent, Québec', { city: 'Saint-Laurent', province: 'QC' }],
  ['Trois-Rivières', { city: 'Trois-Rivières', province: 'QC' }],
  ['Whitehorse, Yukon', { city: 'Whitehorse', province: 'YT' }],
  ['Yellowknife, Northwest Territories', { city: 'Yellowknife', province: 'NT' }],
  ['Iqaluit, Nunavut', { city: 'Iqaluit', province: 'NU' }],
  ['Charlottetown, Prince Edward Island', { city: 'Charlottetown', province: 'PE' }],
  ['Gatineau, Québec', { city: 'Gatineau', province: 'QC' }],
  ['Toronto Headquarters', { city: 'Toronto', province: 'ON' }],
  ['Greater Toronto Area', { city: 'Toronto', province: 'ON' }],
  ['GTA', { city: 'Toronto', province: 'ON' }],
  ['Toronto Ontario', { city: 'Toronto', province: 'ON' }],
  ['Ottawa, ON (On-site)', { city: 'Ottawa', province: 'ON', remote: 'onsite' }],
  ['Edmonton, AB - Hybrid', { city: 'Edmonton', province: 'AB', remote: 'hybrid' }],
  ['Winnipeg, Manitoba (Hybride)', { city: 'Winnipeg', province: 'MB', remote: 'hybrid' }],
  ['CA-ON-Toronto', { city: 'Toronto', province: 'ON' }],
  ['London, ON', { city: 'London', province: 'ON' }],
  ['Kingston, Ontario', { city: 'Kingston', province: 'ON' }],
  ['Toronto, CA', { city: 'Toronto', province: 'ON' }],
  ['Fredericton, Nouveau-Brunswick', { city: 'Fredericton', province: 'NB' }],
  ['Vancouver, Colombie-Britannique', { city: 'Vancouver', province: 'BC' }],
  ['Canada', { canada: 'yes', city: null, province: null, remote: 'unknown' }],
  ['North America (Remote)', { canada: 'yes', remote: 'remote_ca' }],
  [['London', 'San Francisco', 'Toronto', 'Montreal'], { canada: 'yes', city: 'Toronto', province: 'ON' }],
  [['Canada Remote', 'USA Remote'], { canada: 'yes', remote: 'remote_ca' }],
];

const dropped: Case[] = [
  ['Remote, US', { canada: 'no' }],
  ['Remote - US', { canada: 'no' }],
  ['Remote (US)', { canada: 'no' }],
  ['Remote, USA', { canada: 'no' }],
  ['United States', { canada: 'no' }],
  ['San Francisco, CA', { canada: 'no' }],
  ['Salt Lake City, UT', { canada: 'no' }],
  ['Atlanta, Georgia - USA', { canada: 'no' }],
  ['New York, NY', { canada: 'no' }],
  ['Washington, DC', { canada: 'no' }],
  ['Austin, TX', { canada: 'no' }],
  ['Vancouver, WA', { canada: 'no' }],
  ['London, England, United Kingdom', { canada: 'no' }],
  ['London, UK', { canada: 'no' }],
  ['Mexico City', { canada: 'no' }],
  ['Remote - Germany', { canada: 'no' }],
  ['Tokyo, Japan', { canada: 'no' }],
  ['Bucharest, Romania', { canada: 'no' }],
  ['Warehouse - Ashland, VA', { canada: 'no' }],
  ['Cambridge, MA', { canada: 'no' }],
  ['US-CA-San Francisco', { canada: 'no' }],
  [['Remote, USA'], { canada: 'no' }, { country: 'US', workplace: 'remote' }],
  ['Paris, France', { canada: 'no' }],
];

const unknown: Case[] = [
  ['', { canada: 'unknown', city: null, province: null, remote: 'unknown' }],
  ['Remote', { canada: 'unknown', remote: 'unknown' }],
  ['Worldwide', { canada: 'unknown' }],
  ['Springfield', { canada: 'unknown' }],
  ['London', { canada: 'unknown', city: null }],
];

const withHints: Case[] = [
  ['Mississauga', { canada: 'yes', city: 'Mississauga', remote: 'remote_ca' }, { country: 'CA', workplace: 'remote' }],
  ['Remote', { canada: 'yes', remote: 'remote_ca' }, { country: 'CA' }],
  ['Canada', { remote: 'remote_ca' }, { country: 'CA', workplace: 'remote' }],
  ['Ottawa, ON', { remote: 'hybrid' }, { workplace: 'hybrid' }],
  ['Toronto, ON', { remote: 'onsite' }, { workplace: 'onsite' }],
  ['London', { canada: 'yes', city: 'London', province: 'ON' }, { country: 'Canada' }],
  ['London', { canada: 'no' }, { country: 'United Kingdom' }],
  ['Remote', { canada: 'no' }, { country: 'US' }],
  // Text that names only non-Canadian places beats a CA country hint.
  ['San Francisco, CA', { canada: 'no' }, { country: 'CA' }],
  // A Canadian place in the text beats a foreign country hint (secondary locations).
  [['London', 'Toronto'], { canada: 'yes', city: 'Toronto' }, { country: 'United Kingdom' }],
  // Explicit hybrid text wins over a remote hint.
  ['Toronto (Hybrid)', { remote: 'hybrid' }, { workplace: 'remote' }],
];

function check([input, expected, hints]: Case) {
  const parsed = parseLocation(input, hints);
  expect(parsed).toMatchObject(expected);
}

describe('parseLocation', () => {
  it(`has at least 30 cases (${kept.length + dropped.length + unknown.length + withHints.length})`, () => {
    expect(kept.length + dropped.length + unknown.length + withHints.length).toBeGreaterThanOrEqual(30);
  });
  describe('Canadian locations are kept', () => {
    it.each(kept)('%j', (...c) => check(c));
  });
  describe('non-Canadian locations are dropped', () => {
    it.each(dropped)('%j', (...c) => check(c));
  });
  describe('unrecognized locations are unknown', () => {
    it.each(unknown)('%j', (...c) => check(c));
  });
  describe('structured hints fill gaps', () => {
    it.each(withHints)('%j with %j', (...c) => check(c));
  });

  it('is bounded on hostile input', () => {
    const huge = 'Toronto, ON; '.repeat(50_000);
    const t0 = performance.now();
    expect(parseLocation(huge).city).toBe('Toronto');
    expect(parseLocation('('.repeat(500) + 'Canada').canada).toBe('yes');
    expect(parseLocation('('.repeat(100_000)).canada).toBe('unknown');
    expectElapsedWithin(t0, 2000);
  });
});

describe('B1-A04: multi-country remote including Canada', () => {
  it.each(['Remote US/Canada', 'Remote - US / Canada', 'Remote: USA / Canada / UK', 'US or Canada (Remote)', 'Remote - USA & Canada'])(
    '%s is remote_ca',
    (input) => {
      expect(parseLocation(input)).toMatchObject({ canada: 'yes', remote: 'remote_ca' });
    },
  );

  it.each<[string, Partial<ParsedLocation>]>([
    ['Remote US / Toronto, ON', { canada: 'yes', city: 'Toronto', remote: 'unknown' }],
    ['Remote US / Canada (Hybrid)', { canada: 'yes', remote: 'hybrid' }],
    ['US/Canada', { canada: 'yes', remote: 'unknown' }],
    // B1-RA03: a parenthesized qualifier ties "Remote" to that region only.
    ['Remote (US) | Canada', { canada: 'yes', remote: 'unknown' }],
    ['Remote US', { canada: 'no' }],
  ])('%s keeps its workplace type', (input, expected) => {
    expect(parseLocation(input)).toMatchObject(expected);
  });
});
