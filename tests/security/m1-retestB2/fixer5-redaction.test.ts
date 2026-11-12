/**
 * Fixer 5 regressions for B1-RB2-01…04 (cloud redaction), beyond the retest B2 cases.
 */
import { describe, expect, it } from 'vitest';
import { buildRedactionRules } from '../../../src/main/llm/redaction-rules';
import { createPiiRedactor, type RedactionRules } from '../../../src/main/llm/redact';
import { createRedactor } from '../../../src/main/log/redact';
import { ProfileSchema } from '../../../src/shared/contracts/application';

const PROFILE: RedactionRules = { sensitiveValues: ['+1 416 555 0199', 'jane.doe@example.com', 'M5V 2T6'], salary: { min: 95_000, max: 110_000 } };
const cloud = (s: string, rules: RedactionRules = {}) => createPiiRedactor(rules).redact(s).text;

describe('B1-RB2-01: generic phones still masked, amounts/dates/counts not', () => {
  it.each(['416-555-0199', '(416) 555-0199', '416/555/0199', '1-800-555-0100', '+1 416 555 0199', '+44 20 7946 0958', '0300 1234567', '020 7946 0958', '01 23 45 67 89', '98765 43210', '98765-43210', 'call +1 416 555 0199 today'])(
    'phone %s',
    (s) => expect(cloud(`x ${s} y`)).toContain('[REDACTED_PHONE]'),
  );
  it.each(['$65000-70000', 'CAD 65000-70000', '65000-75000 CAD', '90000-95000 per year', '65000-70000/yr', '05/2019 - 06/21', '01/2020 - 03/2022', '100/200/1000 rps', '200 300 4000 tokens', '+15 000 000 users', '+12,500,000 downloads'])(
    'not a phone: %s',
    (s) => expect(cloud(`x ${s} y`)).toBe(`x ${s} y`),
  );
  it('a range touching the Profile salary masks only the matching end', () => {
    expect(cloud('from $95k to $3M', PROFILE)).toBe('from [REDACTED_SALARY] to $3M');
    expect(cloud('band $80,000 - $95,000', PROFILE)).toBe('band $80,000 - [REDACTED_SALARY]');
    expect(cloud('expecting $95k-$110k', PROFILE)).toBe('expecting [REDACTED_SALARY]');
  });
  it('logs still mask the employer range as a salary', () => {
    expect(createRedactor().redact('Salary: $65000-70000')).not.toMatch(/65000/);
  });
});

describe('B1-RB2-02: number words, bare hourly ranges, glued ranges', () => {
  it.each(['ninety-five thousand', 'ninety five thousand', 'one hundred and ten thousand', 'a hundred ten grand', '95 grand', 'ninety-five to one hundred ten thousand', '95 - 110 thousand', '95K110K', '$95 and $110 thousand'])(
    '%s',
    (s) => {
      const r = createPiiRedactor(PROFILE);
      const out = r.redact(`x ${s} y`).text;
      expect(out).not.toMatch(/95|110|ninety|hundred/i);
      expect(r.leftovers(out)).toEqual([]);
    },
  );
  it('other number words and bare ranges are left alone', () => {
    for (const s of ['ninety thousand', 'seventy-five thousand users', 'expecting 45 to 60', 'one of twenty']) {
      expect(cloud(s, PROFILE)).toBe(s);
    }
    expect(cloud('expecting 45 to 55', { salary: { min: 45, max: 55 } })).toBe('expecting [REDACTED_SALARY]');
    expect(cloud('team of 45 to 55', PROFILE)).toBe('team of 45 to 55');
  });
});

describe('B1-RB2-03: values that are substrings of the tags', () => {
  it.each(['Reda', 'Sonal', 'Act', 'Ed', 'Acted', 'Redacted', 'Phone', 'Salary', 'Email'])('value %s', (v) => {
    const r = createPiiRedactor({ sensitiveValues: [v], salary: { min: 95_000, max: 110_000 } });
    const out = r.redact(`Contact ${v} at a@b.com or 416-555-0199, $95k`).text;
    expect(out).toBe('Contact [REDACTED_PERSONAL] at [REDACTED_EMAIL] or [REDACTED_PHONE], [REDACTED_SALARY]');
    expect(r.leftovers(out)).toEqual([]);
  });
  it('a value still in the text is reported', () => {
    expect(createPiiRedactor({ sensitiveValues: ['Reda'] }).leftovers('[REDACTED_EMAIL] Reda')).toEqual(['reda']);
  });
  it('private-use characters in the input cannot forge a placeholder', () => {
    const out = cloud('a  b');
    expect(out).not.toContain('[REDACTED');
  });
});

describe('B1-RB2-04: spacing variants and phone extensions', () => {
  it.each(['M5V2T6', 'M5V-2T6', 'm5v  2t6', 'M5V - 2T6'])('stored "M5V 2T6", text %s', (s) => {
    const r = createPiiRedactor(PROFILE);
    expect(r.redact(`x ${s} y`).text).toBe('x [REDACTED_PERSONAL] y');
    expect(r.leftovers(`x ${s} y`)).not.toEqual([]);
  });
  it('stored without the space, text with it', () => {
    expect(cloud('x M5V 2T6 y', { sensitiveValues: ['M5V2T6'] })).toBe('x [REDACTED_PERSONAL] y');
  });
  it.each(['416-555-0199 ext. 12', '416 555 0199 x12', '(416) 555-0199, extension 12'])('phone stored as %s', (v) => {
    expect(cloud('call 4165550199 now', { sensitiveValues: [v] })).not.toMatch(/0199/);
  });
  it('multi-word values match with hyphens or no space', () => {
    for (const s of ['Jane Doe', 'Jane-Doe', 'JaneDoe', 'jane   doe']) expect(cloud(`x ${s} y`, { sensitiveValues: ['Jane Doe'] })).toBe('x [REDACTED_PERSONAL] y');
  });
});

describe('buildRedactionRules (B1-RB2-04 note for M2)', () => {
  const profile = ProfileSchema.parse({
    contact: { firstName: 'Jane', lastName: 'Doe', email: 'jane.doe@example.com', phone: '416-555-0199 ext. 12', city: 'Toronto', province: 'ON' },
    workAuthorization: 'permanent_resident',
    requiresSponsorship: false,
    salary: { min: 95_000, max: 110_000, currency: 'CAD', period: 'year' },
    selfId: { gender: 'man', visibleMinority: 'yes' },
  });
  const rules = buildRedactionRules(profile);
  it('passes contact, salary and the work-auth phrase; never city, province or enum words', () => {
    expect(rules.salary).toEqual({ min: 95_000, max: 110_000 });
    expect(rules.sensitiveValues).toEqual(expect.arrayContaining(['Jane', 'Doe', 'Jane Doe', 'jane.doe@example.com', '416-555-0199 ext. 12', 'permanent resident']));
    for (const bad of ['Toronto', 'ON', 'man', 'yes', 'no', 'false', 'permanent_resident', 'prefer_not', 'other']) expect(rules.sensitiveValues).not.toContain(bad);
  });
  it('end to end: a job posting keeps the city, the resume loses the user values', () => {
    const r = createPiiRedactor(rules);
    expect(r.redact('Toronto-based team, hybrid').text).toBe('Toronto-based team, hybrid');
    const out = r.redact('Jane Doe, 4165550199, expecting ninety-five thousand').text;
    expect(out).not.toMatch(/Jane|Doe|0199|ninety/);
    expect(r.leftovers(out)).toEqual([]);
  });
  it('an empty profile gives no values and no salary', () => {
    expect(buildRedactionRules(ProfileSchema.parse({}))).toEqual({ sensitiveValues: [], salary: null });
  });
  it('a self-described gender of 4+ characters is passed', () => {
    const p = ProfileSchema.parse({ selfId: { gender: 'self_describe', genderSelfDescribe: 'Two-Spirit' } });
    expect(buildRedactionRules(p).sensitiveValues).toEqual(['Two-Spirit']);
  });
});
