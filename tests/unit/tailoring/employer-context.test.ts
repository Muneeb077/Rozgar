/**
 * Fixer M2-F (round 3), B2-F01: a name in an employer context ("at X", "joined X", "a X employee",
 * "X was my employer") is grounded only by the cited entry's organisation (or the source bullet
 * saying the same thing), never by a pool skill that is itself a brand.
 */
import { describe, expect, it } from 'vitest';
import type { ContentItem } from '../../../src/shared/contracts/content';
import { verifyTailoring } from '../../../src/main/tailoring';

const B = 'Built the billing dashboard for the finance team';
const src = { source: { kind: 'tex' as const, ref: 'm' }, locked: false, pinned: false };
function pool(bullets: string[], skills: string): ContentItem[] {
  return [
    { id: 'h', parentId: null, section: 'experience', text: '', fields: { title: 'Developer', org: 'Lighthouse Data Systems' }, order: 0, ...src },
    ...bullets.map((text, i) => ({ id: `b${i}`, parentId: 'h', section: 'experience' as const, text, fields: {}, order: i, ...src })),
    { id: 's', parentId: null, section: 'skills', text: skills, fields: { title: 'Skills' }, order: 9, ...src },
  ];
}
function accepted(p: ContentItem[], text: string): boolean {
  const r = verifyTailoring({ sections: [{ section: 'experience', items: [{ itemId: 'h', bullets: [{ sourceItemId: 'b0', text }] }] }], skills: [] }, p);
  return r.selection.sections.find((s) => s.section === 'experience')!.items[0]!.bullets[0]!.text === text;
}

describe('B2-F01: employer contexts need the entry organisation', () => {
  it.each([
    ['Shopify', 'Built Shopify apps for merchants', `${B} for Shopify`],
    ['Stripe', 'Integrated Stripe payments', `${B} after I joined Stripe`],
    ['Shopify', 'Built Shopify apps for merchants', `${B} as a Shopify alumnus`],
    ['Salesforce', 'Customized Salesforce reports', `${B}; Salesforce was my employer`],
    ['Google Cloud', 'Deployed services on Google Cloud', `${B} as a Google Cloud contractor`],
  ])('pool skill %s does not ground "%s" / "%s"', (skill, other, rw) => {
    expect(accepted(pool([B, other], skill), rw)).toBe(false);
  });

  it.each([
    [`${B} at Lighthouse Data Systems`, 'the entry organisation'],
    [`${B} at Lighthouse`, 'part of the entry organisation'],
  ])('keeps "%s" (%s)', (rw) => {
    expect(accepted(pool([B], 'TypeScript'), rw)).toBe(true);
  });

  it('round 4: a brand skill used as a tool is added only from the same source bullet ("with Stripe", "on Google Cloud")', () => {
    // Was accepted from a sibling bullet; the 2026-11-17 decision changes the expected result.
    expect(accepted(pool([B, 'Integrated Stripe payments'], 'Stripe'), `${B} with Stripe`)).toBe(false);
    expect(accepted(pool([B, 'Deployed services on Google Cloud'], 'Google Cloud'), `${B} on Google Cloud`)).toBe(false);
    expect(accepted(pool(['Integrated Stripe payments'], 'Stripe'), 'Integrated Stripe payments for the finance team')).toBe(true);
  });

  it('the source bullet saying "for Shopify" grounds the same words in its rewrite', () => {
    const s = 'Built reporting apps for Shopify merchants';
    expect(accepted(pool([s], 'Shopify'), 'Built reporting apps for Shopify merchants and their teams')).toBe(true);
  });
});
