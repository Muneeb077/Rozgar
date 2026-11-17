import { describe, expect, it } from 'vitest';
import { ProfileSchema } from '../../../src/shared/contracts';
import {
  ANSWER_FILL_THRESHOLD,
  chooseOption,
  locationText,
  matchField,
  profileKeyFor,
} from '../../../src/main/apply/matcher';
import { labelSimilarity, MAX_LABEL_CHARS, normalizeLabel } from '../../../src/main/apply/text';
import { syntheticProfile } from '../../helpers/apply-fixtures';
import { expectWithinBudget } from '../../helpers/perf';

const p = syntheticProfile();

describe('normalizeLabel / labelSimilarity', () => {
  it('drops required markers, (optional), punctuation and case', () => {
    expect(normalizeLabel('First Name*')).toBe('first name');
    expect(normalizeLabel('Phone ✱')).toBe('phone');
    expect(normalizeLabel('E-mail (optional)')).toBe('e mail');
    expect(normalizeLabel('I Don’t Wish To Answer')).toBe('i dont wish to answer');
  });

  it('identical normalized labels score 1, fuzzy matches stay below 1', () => {
    expect(labelSimilarity('Why Wealthsimple?', 'why wealthsimple')).toBe(1);
    const s = labelSimilarity('Do you have any experience in lead outbound generation?', 'Do you have experience with outbound lead generation?');
    expect(s).toBeGreaterThanOrEqual(ANSWER_FILL_THRESHOLD);
    expect(s).toBeLessThan(1);
    expect(labelSimilarity('What is your strongest programming language?', 'Which cloud platforms have you used?')).toBeLessThan(0.5);
  });

  it('is linear on hostile labels (clipped to MAX_LABEL_CHARS)', () => {
    const huge = `${'a b '.repeat(500_000)}?`;
    expect(normalizeLabel(huge).length).toBeLessThanOrEqual(MAX_LABEL_CHARS);
    expectWithinBudget(() => labelSimilarity(huge, huge.slice(1)), 50, 'labelSimilarity');
  });
});

describe('matchField: Profile fields by label', () => {
  const cases: [string, string, string | undefined][] = [
    ['First Name*', 'first_name', 'Jordan'],
    ['Last Name', 'last_name', 'Testperson'],
    ['Full name✱', 'full_name', 'Jordan Testperson'],
    ['Name', 'full_name', 'Jordan Testperson'],
    ['Email', 'email', 'jordan.testperson@example.com'],
    ['Phone Number', 'phone', '+1 416 555 0100'],
    ['LinkedIn Profile', 'linkedin', 'https://www.linkedin.com/in/jordan-testperson-example'],
    ['LinkedIn URL', 'linkedin', 'https://www.linkedin.com/in/jordan-testperson-example'],
    ['Github URL', 'github', 'https://github.com/jordan-testperson-example'],
    ['Portfolio URL', 'portfolio', 'https://example.com/jordan'],
    ['Current location', 'location', 'Toronto, Ontario, Canada'],
    ['Location (City)', 'location', 'Toronto, Ontario, Canada'],
    ['What is the location where you permanently reside?', 'location', 'Toronto, Ontario, Canada'],
    ['Country', 'country', 'Canada'],
    ['What is your desired salary?', 'salary', '$80,000–$95,000 CAD per year'],
  ];
  it.each(cases)('%s → %s', (label, key, text) => {
    const m = matchField(label, p, []);
    expect(m.status).toBe('matched');
    if (m.status !== 'matched') return;
    expect(m.intent.key).toBe(key);
    expect(m.intent.source).toBe('profile');
    expect(m.intent.confidence).toBe(1);
    expect(m.intent.text).toBe(text);
  });

  it('recognised fields without a Profile value are "no_value" (left blank, listed)', () => {
    expect(matchField('Other website', p, [])).toEqual({ status: 'no_value', key: 'other_website' });
    const unanswered = ProfileSchema.parse({ ...p, requiresSponsorship: null });
    expect(matchField('Will you require sponsorship?', unanswered, []).status).toBe('no_value');
  });

  it('work authorization: yes only for citizen / PR / open permit, never a guessed "No"', () => {
    const q = 'Are you legally authorized to work in Canada?';
    const intent = (wa: (typeof p)['workAuthorization']) => matchField(q, ProfileSchema.parse({ ...p, workAuthorization: wa }), []);
    for (const wa of ['citizen', 'permanent_resident', 'open_work_permit'] as const) {
      const m = intent(wa);
      expect(m.status === 'matched' && m.intent.choice).toEqual({ kind: 'yes' });
    }
    for (const wa of ['employer_work_permit', 'study_permit', 'other', 'prefer_not'] as const) expect(intent(wa).status).toBe('no_value');
  });

  it('work questions about another country stay blank', () => {
    expect(matchField('Are you legally authorized to work in the United States?', p, []).status).toBe('no_value');
    expect(matchField('Will you now or in the future require sponsorship for a US visa?', p, []).status).toBe('no_value');
  });

  it('"eligible ... without sponsorship" is answered as authorization, not as the sponsorship question', () => {
    const m = matchField('Are you legally eligible to work full time in Canada without sponsorship?', p, []);
    expect(m.status === 'matched' && [m.intent.key, m.intent.choice]).toEqual(['work_authorization_no_sponsorship', { kind: 'yes' }]);
    const needs = ProfileSchema.parse({ ...p, requiresSponsorship: true });
    expect(matchField('Are you legally eligible to work full time in Canada without sponsorship?', needs, []).status).toBe('no_value');
  });

  it('sponsorship follows the Profile (incl. the "sponorship" typo seen on Ashby)', () => {
    for (const q of ['Would you require future sponsorship in order to work for our company in Canada?', 'Do you, now or in the future, require sponorship to work in the country you currently reside in?']) {
      const m = matchField(q, p, []);
      expect(m.status === 'matched' && m.intent.choice).toEqual({ kind: 'no' });
    }
  });

  it('EEO / self-ID only from the Profile; default "prefer not to say"', () => {
    for (const q of ['I identify my gender as:', 'Veteran Status', 'Disability', 'I identify my ethnicity as (select all that apply):', 'I identify my sexual orientation as:']) {
      const m = matchField(q, p, []);
      expect(m.status === 'matched' && m.intent.choice, q).toEqual({ kind: 'prefer_not' });
    }
    const woman = ProfileSchema.parse({ ...p, selfId: { gender: 'woman', disability: 'no' } });
    const g = matchField('Gender', woman, []);
    expect(g.status === 'matched' && g.intent.choice).toEqual({ kind: 'gender', value: 'woman' });
    const d = matchField('Disability', woman, []);
    expect(d.status === 'matched' && d.intent.choice).toEqual({ kind: 'no' });
  });

  it('pronouns, consent and unknown questions are not Profile fields', () => {
    for (const q of ['Pronouns', 'Interview Recording Consent', 'Current company', 'I have read the privacy notice']) {
      expect(profileKeyFor(q), q).toBeNull();
    }
  });
});

describe('matchField: screening answers', () => {
  const answers = [
    { question: 'Why do you want to work at Example Co?', answer: 'Synthetic answer A' },
    { question: 'How many years of TypeScript experience do you have?', answer: '4' },
    { question: 'Empty', answer: '   ' },
  ];

  it('exact normalized question → confidence 1', () => {
    const m = matchField('Why do you want to work at Example Co? *', p, answers);
    expect(m).toMatchObject({ status: 'matched', intent: { source: 'answer', confidence: 1, text: 'Synthetic answer A' } });
  });

  it(`fuzzy ≥ ${ANSWER_FILL_THRESHOLD} fills with its confidence`, () => {
    const m = matchField('How many years of experience with TypeScript do you have?', p, answers);
    expect(m.status).toBe('matched');
    if (m.status === 'matched') {
      expect(m.intent.text).toBe('4');
      expect(m.intent.confidence).toBeGreaterThanOrEqual(ANSWER_FILL_THRESHOLD);
      expect(m.intent.confidence).toBeLessThan(1);
      expect(m.intent.matchedQuestion).toBe(answers[1]!.question);
    }
  });

  it('below the threshold stays blank, with a suggestion when somewhat close', () => {
    const m = matchField('How many years of Python experience?', p, answers);
    expect(m.status).toBe('unmatched');
    if (m.status === 'unmatched') expect(m.suggestion?.question).toBe(answers[1]!.question);
    expect(matchField('Describe your favourite hobby', p, answers)).toEqual({ status: 'unmatched' });
  });

  it('blank answers are never used', () => {
    expect(matchField('Empty', p, answers).status).toBe('unmatched');
  });
});

describe('chooseOption', () => {
  it('picks the one option that expresses the intent', () => {
    expect(chooseOption(['Yes', 'No'], { kind: 'yes' })).toBe(0);
    expect(chooseOption(['Yes', 'No'], { kind: 'no' })).toBe(1);
    expect(chooseOption(['I am not a veteran', 'I identify as a veteran', 'I do not wish to answer'], { kind: 'prefer_not' })).toBe(2);
    expect(chooseOption(['I am a veteran', 'I am not a veteran', 'Decline to self-identify'], { kind: 'no' })).toBe(1);
    expect(chooseOption(['I am a veteran', 'I am not a veteran', 'Decline to self-identify'], { kind: 'yes' })).toBe(0);
    expect(
      chooseOption(['Yes, I Have A Disability', 'No, I Don’t Have A Disability', 'I Don’t Wish To Answer'], { kind: 'prefer_not' }),
    ).toBe(2);
    expect(chooseOption(['Yes, I Have A Disability', 'No, I Don’t Have A Disability', 'I Don’t Wish To Answer'], { kind: 'no' })).toBe(1);
    expect(chooseOption(['Man', 'Woman', 'Non-Binary', 'Prefer not to answer'], { kind: 'gender', value: 'woman' })).toBe(1);
    expect(chooseOption(['Female', 'Male ', 'Gender non-binary'], { kind: 'gender', value: 'man' })).toBe(1);
    expect(chooseOption(['Yes', 'No'], { kind: 'text', text: 'Yes, two years.' })).toBe(0);
  });

  it('returns null when nothing or more than one option matches', () => {
    expect(chooseOption(['Referral', 'LinkedIn', 'Indeed'], { kind: 'prefer_not' })).toBeNull();
    expect(chooseOption(['Yes', 'Yes - Former Intern', 'No'], { kind: 'yes' })).toBeNull();
    expect(chooseOption(['Select...', 'Prefer not to say', 'Decline to answer'], { kind: 'prefer_not' })).toBeNull();
    expect(chooseOption(['Yes', 'No'], { kind: 'text', text: 'Sometimes' })).toBeNull();
  });
});

describe('locationText', () => {
  it('city, province name, Canada; null without a city', () => {
    expect(locationText(p)).toBe('Toronto, Ontario, Canada');
    expect(locationText(ProfileSchema.parse({ contact: { city: '' } }))).toBeNull();
  });
});
