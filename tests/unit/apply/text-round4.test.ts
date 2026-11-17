/** B2-X06–X08 (round 4): unit-glued numbers, Roman numerals, C-family spellings, answer-format hints. */
import { describe, expect, it } from 'vitest';
import { distinctTerms, normalizeLabel, numbersIn, techTermsIn } from '../../../src/main/apply/text';

describe('numbersIn (B2-X06, B2-X07)', () => {
  it('reads numbers glued to a unit', () => {
    expect(numbersIn('Up to 40hrs, 50km, 5yrs, 3yr, 10k, $50k, 2x')).toEqual(['10000', '2', '3', '40', '5', '50', '50000']);
    expect(numbersIn('$50k')).toEqual(numbersIn('$50,000'));
  });
  it('does not read digits inside identifiers', () => {
    expect(numbersIn('Experience with k8s, EC2, S3, IPv6 and 2FA?')).toEqual([]);
  });
  it('reads capital Roman numerals; a lone "I" only after a level word', () => {
    expect(numbersIn('Level II')).toEqual(['2']);
    expect(numbersIn('Level III')).toEqual(['3']);
    expect(numbersIn('Class XIV')).toEqual(['14']);
    expect(numbersIn('Level I')).toEqual(['1']);
    expect(numbersIn('Can I relocate?')).toEqual([]);
    expect(numbersIn('Experience with C or civil law?')).toEqual([]);
  });
});

describe('C-family spellings (B2-X07)', () => {
  it.each([
    ['C ++', 'c++'],
    ['C + +', 'c++'],
    ['C plus plus', 'c++'],
    ['C♯', 'c#'],
    ['C Sharp', 'c#'],
    ['F Sharp', 'f#'],
    ['F♯', 'f#'],
  ])('"%s" normalises to %s', (raw, want) => {
    expect(normalizeLabel(`Experience with ${raw}`)).toBe(`experience with ${want}`);
    expect([...techTermsIn(`Experience with ${raw}`)]).toEqual([...techTermsIn(`Experience with ${want.toUpperCase()}`)]);
  });
});

describe('answer-format hints (B2-X08)', () => {
  it.each([
    'Valid permit? Yes or No',
    'Valid permit? (Yes or No)',
    'Valid permit? Yes/No/N/A',
    'Valid permit? (Yes/No/N/A)',
  ])('"%s" drops the hint', (raw) => {
    expect(normalizeLabel(raw)).toBe('valid permit');
  });
  it.each(['No of years', 'Nº of years', '№ of years', 'No. of years'])('"%s" reads number', (raw) => {
    expect(normalizeLabel(raw)).toBe('number of years');
  });
  it('a real negation still blocks', () => {
    expect(distinctTerms('Do you have no permit? Yes or No', 'Do you have a permit? Yes or No')).toBe(true);
    expect(distinctTerms('Are you not willing? Yes/No/N/A', 'Are you willing?')).toBe(true);
  });
});
