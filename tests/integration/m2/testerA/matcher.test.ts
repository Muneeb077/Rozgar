/**
 * Tester A (M2 round 1): screening-answer label matching at its thresholds (exact → fuzzy ≥ 0.8 →
 * suggestion ≥ 0.5 → blank) and EEO / self-ID defaults ("prefer not to say" from a default Profile,
 * never a guess). Pure functions from `src/main/apply/matcher.ts`; synthetic labels.
 */
import { describe, expect, it } from 'vitest';
import { ANSWER_FILL_THRESHOLD, ANSWER_SUGGEST_THRESHOLD, chooseOption, matchField } from '../../../../src/main/apply';
import { labelSimilarity } from '../../../../src/main/apply/text';
import { defaultProfile, ProfileSchema, type Profile } from '../../../../src/shared/contracts';

const profile = (): Profile => ProfileSchema.parse({ ...defaultProfile(), contact: { ...defaultProfile().contact, firstName: 'Jordan', lastName: 'Testperson', email: 'jordan.testperson@example.com', city: 'Toronto', province: 'ON' } });

describe('thresholds', () => {
  it('are 0.8 to fill and 0.5 to suggest', () => {
    expect(ANSWER_FILL_THRESHOLD).toBe(0.8);
    expect(ANSWER_SUGGEST_THRESHOLD).toBe(0.5);
  });

  it('exact (normalized) question → confidence 1', () => {
    const m = matchField('Why do you want to join us?*', profile(), [{ question: 'why do you want to join us', answer: 'Synthetic reason.' }]);
    expect(m).toMatchObject({ status: 'matched', intent: { confidence: 1, text: 'Synthetic reason.' } });
  });

  it('a pair at exactly 0.8 fills; just under 0.8 only suggests', () => {
    // 5 vs 5 content tokens sharing 4 → 0.8.
    const at = 'Describe largest distributed system built';
    const stored = 'Describe largest distributed platform built';
    expect(labelSimilarity(at, stored)).toBeCloseTo(0.8, 5);
    expect(matchField(at, profile(), [{ question: stored, answer: 'A' }]).status).toBe('matched');
    // 5 vs 6 sharing 4 → 0.727.
    const under = 'Describe largest distributed platform built alone';
    expect(labelSimilarity(at, under)).toBeLessThan(0.8);
    const m = matchField(at, profile(), [{ question: under, answer: 'A' }]);
    expect(m.status).toBe('unmatched');
    expect(m).toMatchObject({ suggestion: { question: under } });
  });

  it('below 0.5 there is no suggestion; empty answers are never used', () => {
    expect(matchField('Favourite colour of the office walls', profile(), [{ question: 'Years of Python experience', answer: '5' }])).toEqual({ status: 'unmatched' });
    expect(matchField('Why do you want to join us?', profile(), [{ question: 'Why do you want to join us?', answer: '   ' }])).toEqual({ status: 'unmatched' });
  });

  it('the application’s own answer wins over a saved answer for the same question', () => {
    const m = matchField('How did you hear about us?', profile(), [
      { question: 'How did you hear about us?', answer: 'Own answer' },
      { question: 'How did you hear about us?', answer: 'Saved answer' },
    ]);
    expect(m).toMatchObject({ status: 'matched', intent: { text: 'Own answer' } });
  });

  it('B2-A04: an answer about one technology is not filled into the same question about another', () => {
    const m = matchField('How many years of professional experience do you have with Angular?', profile(), [
      { question: 'How many years of professional experience do you have with React?', answer: '4' },
    ]);
    expect(m.status).not.toBe('matched');
  });

  it('B2-A04: an answer is not filled into the negated question', () => {
    const m = matchField('Are you not currently employed?', profile(), [{ question: 'Are you currently employed?', answer: 'Yes' }]);
    expect(m.status).not.toBe('matched');
  });
});

describe('EEO / self-ID from a default Profile', () => {
  const eeo = (label: string, options: string[]) => {
    const m = matchField(label, profile(), []);
    if (m.status !== 'matched' || !m.intent.choice) return { m, idx: null };
    return { m, idx: chooseOption(options, m.intent.choice) };
  };

  it.each([
    ['Gender', ['Male', 'Female', 'Non-binary', 'Decline to self-identify'], 3],
    ['Are you a protected veteran?', ['I am a protected veteran', 'I am not a protected veteran', 'I do not wish to answer'], 2],
    ['Disability status', ['Yes, I have a disability', 'No, I do not have a disability', 'I do not want to answer'], 2],
    ['Do you identify as Indigenous (First Nations, Métis, Inuit)?', ['Yes', 'No', 'Prefer not to say'], 2],
    ['Do you identify as a member of a visible minority?', ['Yes', 'No', 'Prefer not to answer'], 2],
    ['Race / Ethnicity', ['Asian', 'Black', 'White', 'Two or more races', 'I prefer not to say'], 4],
    ['Sexual orientation', ['Heterosexual', 'Gay or lesbian', 'Bisexual', 'Prefer not to disclose'], 3],
  ])('%s → "prefer not to say"', (label, options, want) => {
    const { m, idx } = eeo(label, options);
    expect(m.status).toBe('matched');
    expect(idx).toBe(want);
  });

  it('no "prefer not" option, or two of them → left blank (never a guess)', () => {
    expect(eeo('Gender', ['Male', 'Female']).idx).toBeNull();
    expect(eeo('Gender', ['Prefer not to say', 'Decline to answer']).idx).toBeNull();
  });

  it('a Profile with an explicit answer uses it; "self describe" still maps to prefer-not', () => {
    const p = ProfileSchema.parse({ ...profile(), selfId: { ...profile().selfId, gender: 'woman', veteran: 'no' } });
    const g = matchField('Gender', p, []);
    expect(g.status === 'matched' && chooseOption(['Man', 'Woman', 'Prefer not to say'], g.intent.choice!)).toBe(1);
    const v = matchField('Veteran status', p, []);
    expect(v.status === 'matched' && chooseOption(['I am a protected veteran', 'I am not a protected veteran', 'Decline'], v.intent.choice!)).toBe(1);
    const sd = ProfileSchema.parse({ ...profile(), selfId: { ...profile().selfId, gender: 'self_describe', genderSelfDescribe: 'Synthetic' } });
    const s = matchField('Gender', sd, []);
    expect(s).toMatchObject({ status: 'matched', intent: { choice: { kind: 'prefer_not' } } });
  });
});

describe('Profile fields and work questions', () => {
  it('work authorization for another country is left blank; Canada is answered', () => {
    const p = ProfileSchema.parse({ ...profile(), workAuthorization: 'citizen', requiresSponsorship: false });
    expect(matchField('Are you legally authorized to work in the United States?', p, []).status).toBe('no_value');
    expect(matchField('Are you legally authorized to work in Canada?', p, [])).toMatchObject({ status: 'matched', intent: { choice: { kind: 'yes' } } });
    expect(matchField('Will you now or in the future require visa sponsorship?', p, [])).toMatchObject({ status: 'matched', intent: { choice: { kind: 'no' } } });
  });

  it('a missing Profile value is reported as such, not filled from an answer', () => {
    const m = matchField('Phone', profile(), [{ question: 'Phone', answer: '+1 000 000 0000' }]);
    expect(m.status).toBe('no_value');
  });
});
