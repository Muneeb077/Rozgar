/**
 * B1-B03 / B1-B05: one normalization + pattern module shared by the cloud redactor and the logger.
 */
import { describe, expect, it } from 'vitest';
import { loadAdjustedMs } from '../../helpers/perf';
import { CLOUD_PII_PATTERNS, LOG_PII_PATTERNS, normalizeForPii, scanNumbers } from '../../../src/main/log/pii';
import { BUILTIN_PATTERNS, createPiiRedactor } from '../../../src/main/llm/redact';
import { createRedactor } from '../../../src/main/log/redact';

describe('normalizeForPii', () => {
  it('folds non-ASCII decimal digits, dash variants, NBSP and removes format characters', () => {
    expect(normalizeForPii('٤١٦ ४१६ ০১২ ๙')).toBe('416 416 012 9');
    expect(normalizeForPii('a–b—c‑d−e')).toBe('a-b-c-d-e');
    expect(normalizeForPii('95 000 $')).toBe('95 000 $');
    expect(normalizeForPii('jo­hn​.doe⁠@x﻿.ca')).toBe('john.doe@x.ca');
  });
});

describe('cloud and log redactors share the email/phone patterns (B1-RB03)', () => {
  it('the LLM built-ins are email + phone only, and every one of them is in the log set', () => {
    expect(BUILTIN_PATTERNS).toBe(CLOUD_PII_PATTERNS);
    expect(new Set(CLOUD_PII_PATTERNS.map((p) => p.kind))).toEqual(new Set(['email', 'phone']));
    for (const p of CLOUD_PII_PATTERNS) expect(LOG_PII_PATTERNS).toContain(p);
  });

  const SAMPLES = [
    '416–555–0199',
    '0300 1234567',
    '020 7946 0958',
    '98765 43210',
    '+49 30 1234 5678',
    '٤١٦-٥٥٥-٠١٩٩',
    'jöhn@exämple.ca',
    'jo­hn.doe@gmail​.com',
  ];
  for (const s of SAMPLES) {
    it(`both mask ${JSON.stringify(s)}`, () => {
      const cloud = createPiiRedactor({}).redact(`x ${s} y`).text;
      const log = createRedactor().redact(`x ${s} y`);
      expect(cloud).toMatch(/^x \[REDACTED_[A-Z_]+\] y$/);
      expect(log).toMatch(/^x \[[a-z_]+\] y$/);
    });
  }

  for (const s of ['95 000 $', '85,000-95,000']) {
    it(`salary ${JSON.stringify(s)}: the log masks it generically, the cloud only as the Profile salary`, () => {
      expect(createRedactor().redact(`x ${s} y`)).toBe('x [salary] y');
      expect(createPiiRedactor({}).redact(`x ${s} y`).text).toBe(`x ${s} y`);
      expect(createPiiRedactor({ salary: { min: 85_000, max: 95_000 } }).redact(`x ${s} y`).text).toBe('x [REDACTED_SALARY] y');
    });
  }

  it('scanNumbers reads groups, lakh grouping, decimals and k/M once', () => {
    const t = scanNumbers('a 95 000,00 $ b 12,00,000 c 1.5M d 120k+ e 1,0000');
    expect(t.map((x) => [x.value * x.mult, x.grouped])).toEqual([
      [95000, true],
      [1200000, true],
      [1500000, false],
      [120000, false],
      [1, false],
    ]);
  });

  it('leaves ordinary numbers alone', () => {
    const r = createPiiRedactor({});
    for (const s of ['Founded in 2015, 2020-2023', 'Node 22.11.0', 'team of 120', 'v0.1.0', '10 to 15 years']) {
      expect(r.redact(s).text).toBe(s);
    }
  });

  it('a phone-shaped Profile value also matches other spellings of its last seven digits', () => {
    const r = createPiiRedactor({ sensitiveValues: ['+92 300 1234567'] });
    expect(r.redact('call 0300-123-4567').text).not.toMatch(/123.?4567/);
  });

  it('stays linear on pathological input at the 200K-char cap', () => {
    const units = ['0 ', '1-', '+1', '9,', 'a@', '$ ', '1.', '1 - ', 'a.', '0', 'x'];
    const cloud = createPiiRedactor({ sensitiveValues: ['+1 416 555 0199'] });
    const log = createRedactor();
    for (const u of units) {
      const s = u.repeat(Math.ceil(200_000 / u.length));
      expect(loadAdjustedMs(() => cloud.redact(s)), `cloud ${u}`).toBeLessThan(200);
      expect(loadAdjustedMs(() => log.redact(s)), `log ${u}`).toBeLessThan(200);
    }
    // Explicit timeout (B1-05): heavy fixture, ~1-3 s idle, over Vitest's 5 s default under full parallel load.
  }, 30_000);
});
