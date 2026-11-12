/**
 * M1 retest B: attacks on the shared PII module (`src/main/log/pii.ts`) used by the cloud redactor
 * (B1-B03) and the log redactor (B1-B05). B1-RB01–RB03 are fixed; the expectations follow the
 * B1-RB03 design (cloud: Profile values + generic email/phone; logs: generic shapes too).
 */
import { describe, expect, it } from 'vitest';
import { loadAdjustedMs } from '../../helpers/perf';
import { z } from 'zod';
import { createLlmGateway } from '../../../src/main/llm/gateway';
import { createPiiRedactor } from '../../../src/main/llm/redact';
import { createRedactor } from '../../../src/main/log/redact';
import { MockProvider } from '../../../src/main/llm/mock';
import { defaultSettings } from '../../../src/shared/contracts/settings';

const cloud = (s: string) => createPiiRedactor({}).redact(s).text;
const log = (s: string) => createRedactor().redact(s);
const DIGITS = /\d{3,}/;
/** The user's own Profile values (B1-RB03: the cloud masks these exactly, not generic shapes). */
const PROFILE = { sensitiveValues: ['+1 416 555 0199'], salary: { min: 95_000, max: 110_000 } };
const cloudWithProfile = (s: string, rules: Parameters<typeof createPiiRedactor>[0] = PROFILE) => createPiiRedactor(rules).redact(s).text;

describe('B1-B03/B05 retest: shapes that are now masked by both redactors', () => {
  // Contact shapes with a "+"/"00" prefix or separators: generic patterns in both redactors.
  const MASKED = [
    '+1 (416) 555-0199', '+14165550199', '(416)555-0199', '1.416.555.0199', '416.555.0199x12', 'tel:+14165550199',
    '４１６-５５５-０１９９', '𝟒𝟏𝟔-𝟓𝟓𝟓-𝟎𝟏𝟗𝟗', '416-٥٥٥-0199', '416 ‒ 555 ‒ 0199', '416 555 0199',
    '+44 (0)20 7946 0958', '07700 900123', '+91-9876543210', '+92-300-1234567', '+33 1 23 45 67 89',
    'john.doe＠gmail.com', 'john.doe@gmail．com', 'JOHN@GMAIL.COM', 'jö­hn@exämple.ca',
  ];
  it.each(MASKED)('%s', (s) => {
    const c = cloud(`x ${s} y`);
    const l = log(`x ${s} y`);
    expect(c).toContain('[REDACTED_');
    expect(c).not.toMatch(DIGITS);
    expect(l).not.toMatch(DIGITS);
  });

  // B1-RB03: bare digit runs are a phone in the cloud only when they are the Profile phone.
  it.each(['٤١٦٥٥٥٠١٩٩', '4165550199', '14165550199'])('bare run %s: log always, cloud when it is the Profile phone', (s) => {
    expect(log(`x ${s} y`)).not.toMatch(DIGITS);
    expect(cloudWithProfile(`x ${s} y`)).not.toMatch(DIGITS);
    expect(cloud(`x ${s} y`)).toMatch(DIGITS);
  });
  it('bare trunk-0 run "03001234567": log always, cloud when it is the Profile phone', () => {
    expect(log('x 03001234567 y')).not.toMatch(DIGITS);
    expect(cloudWithProfile('x 03001234567 y', { sensitiveValues: ['+92 300 1234567'] })).not.toMatch(DIGITS);
  });

  // B1-RB03: generic salary shapes are log-only; the cloud masks the Profile salary in each spelling.
  const SALARY = ['CA$95,000', '95,000 CAD', 'USD95000', '95000 dollars', '€95.000', 'salaire 95 000$', '95 000 $CAD'];
  it.each(SALARY)('salary %s: log generic, cloud as the Profile salary', (s) => {
    expect(log(`x ${s} y`)).not.toMatch(DIGITS);
    const c = cloudWithProfile(`x ${s} y`);
    expect(c).toContain('[REDACTED_SALARY]');
    expect(c).not.toMatch(/\d/);
  });
  it('hourly Profile salary "$45/hr": log generic, cloud with an hourly Profile salary', () => {
    expect(log('x $45/hr y')).not.toMatch(/45/);
    expect(cloudWithProfile('x $45/hr y', { salary: { min: 45, max: 55 } })).toBe('x [REDACTED_SALARY] y');
    // A bare "45" is not the user's salary.
    expect(cloudWithProfile('team of 45 engineers', { salary: { min: 45, max: 55 } })).toBe('team of 45 engineers');
  });
});

describe('B1-RB02: natural spellings that used to leak (all or part)', () => {
  it('B1-RB02 "95 000,00 $" (Quebec salary with cents) is fully masked', () => {
    expect(cloudWithProfile('Salaire visé : 95 000,00 $')).not.toMatch(/95/);
    expect(log('Salaire visé : 95 000,00 $')).not.toMatch(/95/);
  });
  it('B1-RB02 the upper bound of a k-range is masked ("95k-110k", "$95-110K", "95-110k")', () => {
    for (const s of ['95k-110k', '$95-110K', '95-110k']) {
      expect(cloudWithProfile(`range ${s}, remote`), s).toBe('range [REDACTED_SALARY], remote');
      expect(log(`range ${s}, remote`), s).not.toMatch(/95|110/);
    }
  });
  it('B1-RB02 the 00 international prefix is masked with the number ("0092 300 1234567")', () => {
    for (const r of [cloud, log]) {
      expect(r('call 0092 300 1234567')).not.toMatch(/0092|1234567/);
      expect(r('call 0033 1 23 45 67 89')).not.toMatch(/\d{2}/);
    }
  });
  it('B1-RB02 the French national format is masked ("01 23 45 67 89", "01.23.45.67.89")', () => {
    for (const r of [cloud, log]) {
      for (const s of ['01 23 45 67 89', '01.23.45.67.89']) expect(r(`tél. ${s}`), s).not.toMatch(/\d{2}/);
    }
  });
  it('B1-RB02 NANP numbers with "/" or "·" separators are masked', () => {
    for (const r of [cloud, log]) {
      for (const s of ['416/555/0199', '416·555·0199', '416 555 01 99']) expect(r(`x ${s} y`), s).not.toMatch(/0199|01 99/);
    }
  });
  it('B1-RB02 PKR / Rs / ₹ amounts (incl. lakh grouping) are masked', () => {
    for (const s of ['PKR 250,000', 'Rs. 250,000', 'Rs 250000', '250,000 PKR', '₹12,00,000', 'INR 12,00,000']) {
      const amount = s.includes('12') ? 1_200_000 : 250_000;
      expect(cloudWithProfile(`expected ${s}, negotiable`, { salary: { min: amount, max: amount } }), s).toBe('expected [REDACTED_SALARY], negotiable');
      expect(log(`expected ${s}, negotiable`), s).not.toMatch(/250|12,00/);
    }
  });
  it('B1-RB02 the Profile salary in every common spelling (cents, Quebec, k, currency codes, $CA)', () => {
    const SPELLINGS = [
      '95000', '95,000', '95 000', '95.000', "95'000", '95k', '95K', '95 k', '$95K', '$95,000.00', '95 000,00 $', '95.000,00 €',
      'CA$95,000', 'C$95k', 'CAD 95,000', '95,000 CAD', '95 000 $ CA', '95 000 $CA', '95000$', 'USD 95,000', '95,000 USD',
      '$95,000/year', '95k a year', '$95,000 per annum', '95,000 dollars', '95 000 $ - 110 000 $', '95,000 to 110,000', '95 000 à 110 000',
      '$95,000 - $110,000', 'CA$95K–CA$110K',
    ];
    for (const s of SPELLINGS) {
      const out = cloudWithProfile(`Expected: ${s}.`);
      expect(out, s).toContain('[REDACTED_SALARY]');
      expect(out, s).not.toMatch(/9\s?5|110/);
    }
  });
});

describe('B1-RB03: ordinary job / resume text reaches the model', () => {
  const KEEP = [
    'reduced costs by $2M',
    'handled 120k+ users',
    'scaled to 100k/day',
    'serving 50,000 to 100,000 requests',
    '5 000 à 10 000 employés',
    '4 per week',
    'unit 42 tests',
    'Job ID 1234567890',
    'Req #4165550198',
    'grew ARR from $1.2M to $3.4M',
    'cut p99 latency from 950 ms to 120 ms',
    '$5 per hour',
    'Boston, MA 02115',
    '1200 Main Street office',
  ];
  it('B1-RB03 quantified achievements and counts reach the model unchanged (with and without a Profile)', () => {
    for (const s of KEEP) {
      expect(cloud(s), s).toBe(s);
      expect(cloudWithProfile(s), s).toBe(s);
    }
  });
  it('B1-RB03 the user’s own salary and phone are still masked next to such metrics', () => {
    const out = cloudWithProfile('Handled 120k+ users. Expecting $95k-$110k. Call 416 555 0199 or 4165550199.');
    expect(out).toBe('Handled 120k+ users. Expecting [REDACTED_SALARY]. Call [REDACTED_PERSONAL] or [REDACTED_PERSONAL].');
  });
  it('ordinary numbers stay (years, versions, ranges of small numbers, ISO norms)', () => {
    for (const s of ['2019 - 2023', 'from 2015 to 2020', 'ISO 27001', 'ISO 9001:2015', 'Python 3.12', 'TLS 1.3', '10 000 employees', '30-60-90 day plan', '7 to 10 business days', 'port 8080', '24/7 support', 'Apply by 01.02.2023 10:30']) {
      expect(cloud(s), s).toBe(s);
      expect(log(s), s).toBe(s);
    }
  });
});

describe('B1-RB01: the PII scan is linear on grouped numbers and every other pathological shape', () => {
  const N = 200_000; // gateway untrustedChars cap and LongTextSchema (job description) cap
  const fill = (u: string) => u.repeat(Math.ceil(N / u.length)).slice(0, N);
  const time = (fn: () => unknown) => loadAdjustedMs(fn);
  const redactors = {
    cloud: createPiiRedactor({}),
    'cloud+profile': createPiiRedactor({ ...PROFILE, sensitiveValues: [...PROFILE.sensitiveValues, 'jane@example.com', 'Canadian citizen'] }),
    log: createRedactor(),
  };
  const run = (name: keyof typeof redactors, s: string) => {
    const r = redactors[name];
    return 'leftovers' in r ? r.redact(s).text : r.redact(s);
  };
  it('B1-RB01 "1 000 000 …" / "1,000,000 …" at the 200K cap redacts in < 200 ms (cloud and log)', () => {
    for (const s of ['1' + fill('.000'), '1' + fill(',000'), '1' + fill(' 000'), '1' + fill("'000")]) {
      for (const name of Object.keys(redactors) as (keyof typeof redactors)[]) {
        expect(time(() => run(name, s)), `${name} ${JSON.stringify(s.slice(0, 5))}`).toBeLessThan(200);
      }
    }
  }, 120_000);
  it('B1-RB01 every pathological shape in the ledger at 200K chars: < 200 ms per redactor', () => {
    const UNITS = [
      '0 ', '+1 ', '1 a ', 'a@', 'a.', 'a-', '10k ', '1 per ', '(0', '1-', '1 - ', '1k-', '٤', '1 ', '1​',
      ',00', '1,00', '00 ', '0 0', '1/', '1·', '$1 ', '1 $', '1k', '1 to ', '1 à ', '0', '9,', '$ ', '1.', 'x', '00', '+0',
      '0-', '1-1', '12 ', '123 ', '1234 ', '(416) ', '416-', '1 0', 'k1', 'Rs1', '₹1,', 'USD1', '1 USD ', '1 dollars ',
      '1/hr ', '1 an ', '1M ', '0.', '01.', '01 ', '1,00,', '95 ', '95k-', '9 5 0 0 0 ',
    ];
    for (const u of UNITS) {
      for (const s of [fill(u), '1' + fill(u)]) {
        for (const name of Object.keys(redactors) as (keyof typeof redactors)[]) {
          expect(time(() => run(name, s)), `${name} ${JSON.stringify(u)}`).toBeLessThan(200);
        }
      }
    }
  }, 120_000);
});

describe('gateway: what leaves the machine', () => {
  const Out = z.object({ ok: z.boolean() }).strict();
  const gateway = (sensitiveValues: string[]) =>
    createLlmGateway({
      getAiSettings: () => defaultSettings().ai,
      getSecretForUse: () => Promise.resolve('sk-ant-test-0000000000'),
      getRedactionRules: () => ({ sensitiveValues }),
      providers: { claude: new MockProvider(() => ({ ok: true })) },
    });
  it('a Profile phone in another spelling and with mixed scripts is removed from every part of the request', async () => {
    const g = gateway(['+92 300 1234567', 'jane.q@example.com']);
    const p = await g.previewRequest({
      task: 'tailor',
      system: 'sys',
      trusted: 'Jane · ٠٣٠٠-١٢٣٤٥٦٧ · JANE.Q@EXAMPLE.COM',
      untrusted: ['call 0300 123 4567', 'mail jane.q​@example.com'],
      schema: Out,
      maxTokens: 100,
    });
    const all = JSON.stringify(p);
    expect(all).not.toMatch(/1234567|123 4567|jane\.q/i);
  });
  it('note: a number split across two untrusted items is not recognized (each item is redacted on its own)', async () => {
    const g = gateway([]);
    const p = await g.previewRequest({ task: 'tailor', system: 's', trusted: '', untrusted: ['call 416 555', '0199'], schema: Out, maxTokens: 100 });
    // Informational: items are separate documents, so a phone does not naturally span two of them.
    expect(p.untrusted).toEqual(['call 416 555', '0199']);
  });
});
