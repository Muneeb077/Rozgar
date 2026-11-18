/**
 * B3-07: Profile answers map deterministically onto a choice question's own options (Yes/No,
 * "prefer not to respond" variants, gender, self-ID), in tailoring answers and in the fill-time
 * matcher. Never the AI; blank only when no option matches. Uses the recorded Geotab form.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chooseOption } from '../../../src/main/apply/matcher';
import { normalizeQuestions, parseGreenhouseQuestions } from '../../../src/main/sources/questions';
import { createTailoringService } from '../../../src/main/tailoring';
import { structuredAnswer } from '../../../src/main/tailoring/answers';
import { defaultProfile, type Profile, type ScreeningQuestion } from '../../../src/shared/contracts';
import { fixtureImport, fixtureJob, mockGateway } from '../../helpers/tailoring';

const GEOTAB = normalizeQuestions(
  parseGreenhouseQuestions(JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'fixtures', 'questions', 'greenhouse-geotab-5422219008.json'), 'utf8'))),
);
const q = (start: string): ScreeningQuestion => {
  const found = GEOTAB.find((x) => x.label.startsWith(start));
  if (!found) throw new Error(`no Geotab question "${start}"`);
  return found;
};

const citizen = (over: Partial<Profile> = {}): Profile => ({ ...defaultProfile(), workAuthorization: 'citizen', requiresSponsorship: false, ...over });
const answerOf = (question: ScreeningQuestion, p: Profile) => structuredAnswer(question.label, p, question)?.answer;

/** The renderer's check: the stored answer is one of the options (else "not one of the options"). */
const isOption = (question: Pick<ScreeningQuestion, 'kind' | 'options'>, answer: string) =>
  answer === '' || (question.kind === 'boolean' ? ['Yes', 'No'] : (question.options ?? [])).includes(answer);

describe('B3-07: Geotab choice questions get one of their own options', () => {
  it('work authorization and sponsorship (Yes / No) from the Profile facts', () => {
    const auth = q('Are you legally authorized to work');
    const spons = q('Will you now or in the future require sponsorship');
    expect(structuredAnswer(auth.label, citizen())?.answer).toBe('Yes, I am a Canadian citizen.'); // without the options: the Profile text
    expect(answerOf(auth, citizen())).toBe('Yes');
    expect(answerOf(auth, citizen({ workAuthorization: 'permanent_resident' }))).toBe('Yes');
    expect(answerOf(auth, citizen({ workAuthorization: 'study_permit' }))).toBe(''); // no fact for Yes: the user answers
    expect(answerOf(spons, citizen())).toBe('No');
    expect(answerOf(spons, citizen({ requiresSponsorship: true }))).toBe('Yes');
    expect(answerOf(spons, citizen({ requiresSponsorship: null }))).toBe('');
  });

  it('self-ID: "prefer not" variants, gender, disability and veteran wording', () => {
    const ethnicity = q('I identify my ethnicity');
    const gender = q('What gender do you identify as');
    const disability = q('Geotab is committed');
    const veteran = q('If you are a veteran');
    const p = citizen(); // self-ID defaults: prefer not
    expect(answerOf(ethnicity, p)).toBe('Prefer not to respond');
    expect(answerOf(gender, p)).toBe('Prefer not to respond');
    expect(answerOf(disability, p)).toBe('Prefer not to respond');
    expect(answerOf(veteran, p)).toBe('I do not wish to answer');
    const told = citizen({ selfId: { ...p.selfId, gender: 'woman', disability: 'no', veteran: 'no' } });
    expect(answerOf(gender, told)).toBe('Female');
    expect(answerOf(disability, told)).toMatch(/^No, I don.t have a disability/);
    expect(answerOf(veteran, told)).toBe('I am not a veteran');
    expect(answerOf(veteran, citizen({ selfId: { ...p.selfId, veteran: 'yes' } }))).toBe('I identify as a veteran');
  });

  it('every Geotab answer is one of the options or blank (no "not one of the options" flag)', () => {
    for (const p of [citizen(), citizen({ selfId: { ...defaultProfile().selfId, gender: 'man', indigenous: 'yes', visibleMinority: 'yes', disability: 'yes', veteran: 'no' } })]) {
      for (const question of GEOTAB) {
        const a = structuredAnswer(question.label, p, question);
        if (!a || (question.kind !== 'select' && question.kind !== 'multiselect' && question.kind !== 'boolean')) continue;
        expect(isOption(question, a.answer), `${question.label} → ${a.answer}`).toBe(true);
        expect(a.origin).toBe('profile');
      }
    }
  });
});

describe('B3-07: other option sets', () => {
  const sel = (label: string, options: string[]): ScreeningQuestion => ({ label, kind: 'select', required: true, options });

  it('"prefer not to answer / say / disclose / respond" variants and boolean Yes/No', () => {
    for (const opt of ['Prefer not to say', 'I prefer not to disclose', 'Decline to self-identify', 'I do not wish to answer', 'Prefer not to respond']) {
      expect(answerOf(sel('What is your sexual orientation?', ['Heterosexual', 'Gay', 'Bisexual', opt]), citizen())).toBe(opt);
    }
    const bool: ScreeningQuestion = { label: 'Are you legally eligible to work in Canada?', kind: 'boolean', required: true };
    expect(answerOf(bool, citizen())).toBe('Yes');
    expect(answerOf({ label: 'Will you require visa sponsorship?', kind: 'boolean', required: true }, citizen())).toBe('No');
  });

  it('"eligible to work without sponsorship?" is Yes for a citizen who needs none (never the backwards "No")', () => {
    expect(answerOf(sel('Are you eligible to work in Canada without sponsorship?', ['Yes', 'No']), citizen())).toBe('Yes');
    expect(answerOf(sel('Are you eligible to work in Canada without sponsorship?', ['Yes', 'No']), citizen({ requiresSponsorship: null }))).toBe('');
  });

  it('citizenship Yes / No from the status; a work-permit question stays blank', () => {
    expect(answerOf(sel('Are you a Canadian citizen?', ['Yes', 'No']), citizen())).toBe('Yes');
    expect(answerOf(sel('Are you a Canadian citizen?', ['Yes', 'No']), citizen({ workAuthorization: 'permanent_resident' }))).toBe('No');
    expect(answerOf(sel('Are you a Canadian citizen or permanent resident?', ['Yes', 'No']), citizen({ workAuthorization: 'permanent_resident' }))).toBe('Yes');
    expect(answerOf(sel('Do you hold a valid work permit?', ['Yes', 'No']), citizen())).toBe('');
  });

  it('no matching option (or two): blank, never a guess; free-text questions keep the Profile text', () => {
    expect(answerOf(sel('What gender do you identify as?', ['Man', 'Woman', 'Other']), citizen())).toBe('');
    expect(answerOf(sel('Are you legally authorized to work in Canada?', ['Yes', 'Yes, with a permit', 'No']), citizen())).toBe('');
    const text: ScreeningQuestion = { label: 'Are you legally authorized to work in Canada?', kind: 'text', required: true };
    expect(answerOf(text, citizen())).toBe('Yes, I am a Canadian citizen.');
  });

  it('a saved answer maps onto Yes / No when it starts so, and is otherwise kept as written', () => {
    const p = citizen({ savedAnswers: [{ question: 'Do you have a driver’s licence?', answer: 'Yes, a full G licence.' }] });
    expect(answerOf(sel('Do you have a driver’s licence?', ['Yes', 'No']), p)).toBe('Yes');
    expect(answerOf(sel('Do you have a driver’s licence?', ['G', 'G2', 'None']), p)).toBe('Yes, a full G licence.');
  });
});

describe('B3-07: through the tailoring service and the fill-time matcher', () => {
  it('answers() maps captured Geotab choices without calling the AI', async () => {
    const imp = fixtureImport();
    const g = mockGateway({});
    const svc = createTailoringService({
      gateway: g.gateway,
      content: { list: () => imp.items, getTemplate: () => ({ template: imp.template, sourceName: 'master.tex', importedAt: '' }) },
      resume: { build: () => Promise.reject(new Error('unused')) },
      getProfile: () => citizen(),
    });
    const questions = [q('Are you legally authorized to work'), q('Will you now or in the future require sponsorship'), q('What gender do you identify as'), q('If you are a veteran')];
    const r = await svc.answers(fixtureJob(), questions);
    expect(g.mock.calls).toHaveLength(0);
    expect(r.answers.map((a) => a.answer)).toEqual(['Yes', 'No', 'Prefer not to respond', 'I do not wish to answer']);
  });

  it('chooseOption: a stored "I prefer not to answer." picks the form’s decline option', () => {
    expect(chooseOption(['Yes', 'No', 'Prefer not to respond'], { kind: 'text', text: 'I prefer not to answer.' })).toBe(2);
    expect(chooseOption(['I am not a veteran', 'I identify as a veteran', 'I do not wish to answer'], { kind: 'text', text: 'I prefer not to answer.' })).toBe(2);
    expect(chooseOption(['Yes', 'No'], { kind: 'text', text: 'I prefer not to answer.' })).toBeNull();
    // A sentence that only mentions "rather not" is not a decline.
    expect(chooseOption(['Yes', 'No', 'Prefer not to say'], { kind: 'text', text: 'I would rather not relocate to Calgary.' })).toBeNull();
  });
});
