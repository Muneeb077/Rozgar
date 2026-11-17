import { describe, expect, it } from 'vitest';
import { createPiiRedactor } from '../../../src/main/llm/redact';
import { createRedactor } from '../../../src/main/log/redact';

const r = createPiiRedactor();
const redact = (s: string) => r.redact(s).text;
const logRedact = (s: string) => createRedactor().redact(s);

describe('pattern redaction', () => {
  it.each([
    ['jane.doe+jobs@example.co.uk', '[REDACTED_EMAIL]'],
    ['Call (416) 555-0199 today', 'Call [REDACTED_PHONE] today'],
    ['416.555.0199', '[REDACTED_PHONE]'],
    ['416-555-0199 ext. 22', '[REDACTED_PHONE]'],
    ['+1 416 555 0199', '[REDACTED_PHONE]'],
    ['+44 20 7946 0958', '[REDACTED_PHONE]'],
    ['1-800-555-0100', '[REDACTED_PHONE]'],
  ])('%s', (input, expected) => {
    expect(redact(input)).toBe(expected);
  });

  // B1-RB03: generic salary / address / postal shapes are masked in logs only. The cloud masks the
  // user's own salary and address exactly, as Profile values.
  it.each([
    ['M5V 2T6', '[postal]'],
    ['k1a0b1', '[postal]'],
    ['Seattle, WA 98101', 'Seattle, [postal]'],
    ['90210-1234', '[postal]'],
    ['$120,000', '[salary]'],
    ['CA$95,000 - CA$110,000', '[salary]'],
    ['CAD 90,000', '[salary]'],
    ['90,000 CAD', '[salary]'],
    ['$45/hour', '[salary]'],
    ['45 per hour', '[salary]'],
    ['120k - 140k', '[salary]'],
    ['$1.2M', '[salary]'],
  ])('log only: %s', (input, expected) => {
    expect(logRedact(input)).toBe(expected);
    expect(redact(input)).toBe(input);
  });

  it('the Profile salary range is masked in the cloud in any spelling', () => {
    const p = createPiiRedactor({ salary: { min: 95_000, max: 110_000 } });
    expect(p.redact('CA$95,000 - CA$110,000').text).toBe('[REDACTED_SALARY]');
    expect(p.redact('want 95k, max $110K').text).toBe('want [REDACTED_SALARY], max [REDACTED_SALARY]');
    expect(p.redact('$120,000').text).toBe('$120,000');
    expect(p.leftovers('want 95 000 $')).toEqual(['[profile salary]']);
    expect(p.leftovers(p.redact('want 95 000 $').text)).toEqual([]);
  });

  it('logs remove street addresses, units and PO boxes', () => {
    expect(logRedact('I live at 1200 Bay Street, Toronto')).not.toMatch(/1200|Bay Street/);
    expect(logRedact('55-B King St W')).toBe('[address]');
    expect(logRedact('Suite 300')).toBe('[address]');
    expect(logRedact('Apt 4B')).toBe('[address]');
    expect(logRedact('PO Box 123')).toBe('[address]');
    expect(logRedact('12 rue Sainte-Catherine')).not.toContain('12 rue');
  });

  it('the cloud removes the user’s own address as Profile values', () => {
    const p = createPiiRedactor({ sensitiveValues: ['1200 Bay Street', 'Suite 300'] });
    expect(p.redact('I live at 1200 Bay  street, suite 300, Toronto').text).toBe('I live at [REDACTED_PERSONAL], [REDACTED_PERSONAL], Toronto');
  });

  it('leaves ordinary job text alone', () => {
    const text = 'We need 5+ years of TypeScript, React 19 and SQL. Team of 12. Founded in 2015. 3 days per week in office.';
    expect(redact(text)).toBe(text.replace('3 days per week', '3 days per week'));
    expect(r.redact('Node 22 and Postgres 16').count).toBe(0);
  });

  it('counts replacements', () => {
    expect(r.redact('a@b.co, 416-555-0199, $5').count).toBe(2);
    expect(createPiiRedactor({ salary: { min: 5, max: 5 } }).redact('a@b.co, 416-555-0199, $5').count).toBe(3);
  });

  it('normalizes full-width digits before matching', () => {
    expect(redact('４１６-５５５-０１９９')).toBe('[REDACTED_PHONE]');
  });
});

describe('sensitive Profile values', () => {
  const pr = createPiiRedactor({
    sensitiveValues: ['Canadian citizen', 'Requires sponsorship', 'Woman', 'South Asian', 'PR', ' '],
  });

  it('removes values case-insensitively and across whitespace changes', () => {
    expect(pr.redact('Status: canadian   CITIZEN').text).toBe('Status: [REDACTED_PERSONAL]');
    expect(pr.redact('requires\nsponsorship').text).toBe('[REDACTED_PERSONAL]');
    expect(pr.redact('I identify as a woman, South Asian.').text).toBe('I identify as a [REDACTED_PERSONAL], [REDACTED_PERSONAL].');
  });

  it('matches short values only as whole words', () => {
    expect(pr.redact('PR holder').text).toBe('[REDACTED_PERSONAL] holder');
    expect(pr.redact('PRODUCT').text).toBe('PRODUCT');
  });

  it('matches word-like values only as whole words (B1-RC03), other values anywhere', () => {
    expect(pr.redact('Womanhood').text).toBe('Womanhood');
    expect(pr.redact('Woman.').text).toBe('[REDACTED_PERSONAL].');
    const x = createPiiRedactor({ sensitiveValues: ['M5V2T6'] });
    expect(x.redact('codeM5V2T6x').text).toBe('code[REDACTED_PERSONAL]x');
  });

  it('escapes regex metacharacters in values', () => {
    const x = createPiiRedactor({ sensitiveValues: ['C++ (expert)', '$85k+'] });
    expect(x.redact('Skills: C++ (expert); expected $85k+').text).toBe('Skills: [REDACTED_PERSONAL]; expected [REDACTED_PERSONAL]');
  });

  it('leftovers() reports values still present', () => {
    expect(pr.leftovers('a canadian citizen here')).toEqual(['canadian citizen']);
    expect(pr.leftovers(pr.redact('a canadian citizen here').text)).toEqual([]);
  });

  it('applies extra patterns', () => {
    const x = createPiiRedactor({ extraPatterns: [{ kind: 'custom', pattern: /SIN \d{3}-\d{3}-\d{3}/ }] });
    expect(x.redact('my SIN 123-456-789').text).toBe('my [REDACTED_CUSTOM]');
  });
});
