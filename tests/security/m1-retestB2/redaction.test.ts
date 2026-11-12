/**
 * M1 retest B2: attacks on Fixer 4's round-2 redaction (B1-RB01–RB03, `src/main/log/pii.ts`,
 * `src/main/llm/redact.ts`) under the B1-RB03 design: the cloud masks the user's own Profile values
 * exactly plus generic email/phone; other numbers must reach the model.
 * Open bugs are `it.fails` with their id (docs/loop/M1/bugs-retestB2.md).
 */
import { describe, expect, it } from 'vitest';
import { loadAdjustedMs } from '../../helpers/perf';
import { z } from 'zod';
import { createLlmGateway } from '../../../src/main/llm/gateway';
import { MockProvider } from '../../../src/main/llm/mock';
import { createPiiRedactor, type RedactionRules } from '../../../src/main/llm/redact';
import { createRedactor } from '../../../src/main/log/redact';
import { defaultSettings } from '../../../src/shared/contracts/settings';

const PROFILE: RedactionRules = {
  sensitiveValues: ['+1 416 555 0199', 'jane.doe@example.com', 'M5V 2T6'],
  salary: { min: 95_000, max: 110_000 },
};
const HOURLY: RedactionRules = { salary: { min: 45, max: 55 } };
const cloud = (s: string, rules: RedactionRules = PROFILE) => createPiiRedactor(rules).redact(s).text;
const intact = (s: string, rules: RedactionRules = PROFILE) => expect(cloud(`x ${s} y`, rules)).toBe(`x ${s} y`);

describe('verified: the Profile salary is masked in natural spellings', () => {
  it.each([
    '95000', '95,000', '95 000', '95.000', "95'000", '$95K', '$95K+', 'CAD 95k', 'C$95k', '95 000 $', '$ 95,000', '$95,000.00',
    '$95,000/yr', '95000-110000', '95K–110K CAD', '$100-110k', '110 k$', 'USD 110000', '$0.095M', '$95.0K', 'expecting 95-110k',
  ])('%s', (s) => {
    const out = cloud(`x ${s} y`);
    expect(out).toContain('[REDACTED_SALARY]');
    expect(out).not.toMatch(/95|110/);
  });
  it.each(['$45/hr', '45-55/hr', '$45 an hour', '$45.00/hour', '45$/h', '45 dollars an hour'])('hourly Profile salary %s', (s) => {
    expect(cloud(`x ${s} y`, HOURLY)).not.toMatch(/45|55/);
  });
  it('neighbouring amounts that are not the Profile values are left alone', () => {
    for (const s of ['94,999', '$95.5k', '$93,600/yr']) intact(s);
  });
});

describe('verified: the user phone / email in other spellings', () => {
  it.each(['416-555-0199', '(416) 555 0199', '416 5550199', '5550199', '555-0199', '416 555 01 99', 'JANE.DOE@EXAMPLE.COM', 'm5v 2t6'])('%s', (s) => {
    expect(cloud(`x ${s} y`)).not.toMatch(/5550|0199|jane|2t6/i);
  });
});

describe('verified (B1-RB03): resume metrics, versions and job facts pass through', () => {
  it.each([
    'reduced costs by $2M', 'handled 120k+ users', 'serving 100,000 requests', 'v12.4.1', 'version 2.10.3.4567', 'Job ID 1234567890',
    'Req #4165550', 'R-2025-0199', '2019 - 2023', '2023 - 2024 - 2025', 'p99 latency 120 ms', '45% faster', '3.5 years', 'ISBN 978-3-16-148410-0',
    'IP 192.168.100.200', 'lat 43.6532, -79.3832', '2024-01-15', '15.01.2024', 'employed 99999 hours', 'range 80000 - 95000 hours',
    '$120,000 - $140,000 CAD', 'Salary: $70,000-$85,000', '01 2020 - 06 2021',
  ])('%s', (s) => {
    if (s === 'range 80000 - 95000 hours') {
      // 95000 is the Profile min: the whole range is masked (accepted trade-off of exact matching).
      expect(cloud(`x ${s} y`)).toContain('[REDACTED_SALARY]');
      return;
    }
    intact(s);
  });
});

describe('B1-RB2-01: generic phone patterns over-mask employer ranges, date ranges and counts', () => {
  // SECURITY §4.5: "employer salary ranges in job text are deliberately left intact".
  it.each(['Salary: $65000-70000', 'pay range 65000-75000 CAD', '90000-95000 per year'])('employer range %s is masked as a phone', (s) => {
    intact(s, {});
  });
  it.each(['05/2019 - 06/21', '01.2020 - 03.22'])('resume date range %s is masked as a phone', (s) => {
    intact(s, {});
  });
  it.each(['100/200/1000 rps', '200 300 4000 tokens', 'grew to +15 000 000 users'])('metric %s is masked as a phone', (s) => {
    intact(s, {});
  });
  it('a range joined to the Profile amount swallows the other end ("$95k to $3M")', () => {
    expect(cloud('grew ARR from $95k to $3M')).toContain('$3M');
  });
});

describe('B1-RB2-02: Profile salary spellings that still leak', () => {
  it.each(['ninety-five thousand', 'expecting 95 - 110 thousand', 'between $95 and $110 thousand'])('%s', (s) => {
    expect(cloud(`x ${s} y`)).not.toMatch(/95|ninety/i);
  });
  it('a bare hourly range without currency/period ("expecting 45 to 55")', () => {
    expect(cloud('expecting 45 to 55', HOURLY)).not.toMatch(/45/);
  });
  it('glued k-amounts: "95K110K" keeps 95K and then fails the gateway post-check', () => {
    const r = createPiiRedactor(PROFILE);
    const out = r.redact('range 95K110K').text;
    expect(out).not.toMatch(/95/);
    expect(r.leftovers(out)).toEqual([]);
  });
});

describe('B1-RB2-03: a Profile value inside a redaction tag makes every redacted request fail', () => {
  // "Reda" / "Sonal" are real first names; "acted" etc. are substrings of "[REDACTED_PERSONAL]".
  it.each(['Reda', 'Sonal', 'Acted'])('value %s', async (v) => {
    const r = createPiiRedactor({ sensitiveValues: [v] });
    const out = r.redact(`Contact ${v} at a@b.com`).text;
    expect(r.leftovers(out)).toEqual([]);
    // End to end: previewRequest (what a cloud call would send) is refused with redaction_failed.
    const gw = createLlmGateway({
      getAiSettings: () => defaultSettings().ai,
      getSecretForUse: () => Promise.resolve('sk-ant-test-0000000000'),
      getRedactionRules: () => ({ sensitiveValues: [v] }),
      providers: { claude: new MockProvider(() => ({ ok: true })) },
    });
    await expect(gw.previewRequest({ task: 'tailor', system: 'sys', trusted: `${v}, a@b.com`, untrusted: [], schema: z.object({ ok: z.boolean() }), maxTokens: 100 })).resolves.toBeDefined();
  });
  it('control: a value that is not part of a tag works', () => {
    const r = createPiiRedactor({ sensitiveValues: ['Muneeb'] });
    expect(r.leftovers(r.redact('Contact Muneeb at a@b.com').text)).toEqual([]);
  });
});

describe('B1-RB2-04: Profile values only match their exact whitespace layout', () => {
  it.each(['M5V2T6', 'M5V-2T6'])('stored "M5V 2T6", text %s', (s) => {
    expect(cloud(`x ${s} y`)).not.toMatch(/2T6/i);
  });
  it('a phone stored with an extension loses the digit-run match ("4165550199")', () => {
    expect(cloud('call 4165550199', { sensitiveValues: ['416-555-0199 ext. 12'] })).not.toMatch(/0199/);
  });
});

describe('B1-RB01 retest: new pathological shapes at the 200K cap stay < 200 ms', () => {
  const N = 200_000;
  const fill = (u: string) => u.repeat(Math.ceil(N / u.length)).slice(0, N);
  const SHAPES = [
    '1,00,', '12,', '+1 ', '1k-', '$1 to ', '95-', 'a@', '(0', '1/', '1. ', '00 ', '123 ', '416 555 ', "1'000'", '12 k ', '$', '$1',
    '٤', '1,000.000,000 ', '1 per ', 'Rs.1 ', '95K110K', 'Jane  ', 'm5v ', '416 555 0', '0300 ',
  ];
  const redactors: Array<[string, (s: string) => unknown]> = [
    ['cloud', (s) => createPiiRedactor({}).redact(s)],
    ['cloud+profile', (s) => createPiiRedactor({ ...PROFILE, sensitiveValues: [...(PROFILE.sensitiveValues ?? []), 'Jane Doe'] }).redact(s)],
    ['leftovers', (s) => createPiiRedactor(PROFILE).leftovers(s)],
    ['log', (s) => createRedactor().redact(s)],
  ];
  it.each(SHAPES)('%j', (unit) => {
    const text = fill(unit);
    for (const [name, f] of redactors) {
      expect(loadAdjustedMs(() => f(text)), name).toBeLessThan(200);
    }
    const chain = `x@${'a.'.repeat(N / 2 - 2)}1`;
    expect(loadAdjustedMs(() => createPiiRedactor({}).redact(chain))).toBeLessThan(200);
  });
});
