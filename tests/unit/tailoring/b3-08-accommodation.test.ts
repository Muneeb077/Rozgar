/**
 * B3-08 (fix round 2): "accommodation" questions are not disability self-ID questions. They get the
 * user's own saved answer, or a blank for the user to fill; never the disability self-ID answer and
 * never the AI. Real disability self-ID questions keep the `disability` mapping.
 */
import { describe, expect, it } from 'vitest';
import { defaultProfile, type Profile } from '../../../src/shared/contracts/application';
import { classifyQuestion, createTailoringService, structuredAnswer } from '../../../src/main/tailoring';
import { fixtureImport, fixtureJob, mockGateway } from '../../helpers/tailoring';

const disabled = (): Profile => ({ ...defaultProfile(), selfId: { ...defaultProfile().selfId, disability: 'yes' } });

const ACCOMMODATION = [
  'Do you need any accommodation for the interview?',
  'Do you require accommodations during the recruitment process?',
  'Will you need an accommodation to attend an interview?',
  'Describe any accommodations you need.',
  'Do you need any accommodations for a medical condition?',
  'If you require accommodation, please let us know.',
];

const DISABILITY = [
  'Do you have a disability?',
  'Do you identify as a person with a disability?',
  'Do you have a disability that requires accommodation?',
  'Are you neurodivergent?',
  'Do you have a physical or mental impairment?',
];

describe('B3-08: accommodation questions', () => {
  it.each(ACCOMMODATION)('"%s" is an accommodation question, not disability self-ID', (q) => {
    expect(classifyQuestion(q)).toBe('accommodation');
    expect(structuredAnswer(q, disabled())).toMatchObject({ answer: '', origin: 'profile', field: 'accommodation' });
  });

  it.each(DISABILITY)('"%s" stays a disability self-ID question', (q) => {
    expect(classifyQuestion(q)).toBe('disability');
    expect(structuredAnswer(q, disabled())).toMatchObject({ answer: 'Yes', field: 'disability' });
  });

  it('a saved answer of the user fills the accommodation question', () => {
    const p = { ...disabled(), savedAnswers: [{ question: 'Do you need any accommodation for the interview?', answer: 'No, thank you.' }] };
    expect(structuredAnswer('Do you need any accommodation for the interview?', p)).toMatchObject({ answer: 'No, thank you.', field: 'saved_answer' });
  });

  it('a Yes/No accommodation question is left blank (not the disability Yes)', () => {
    expect(structuredAnswer('Do you need any accommodation for the interview?', disabled(), { kind: 'boolean' })).toMatchObject({ answer: '' });
    expect(
      structuredAnswer('Do you need any accommodation for the interview?', disabled(), { kind: 'select', options: ['Yes', 'No', 'I prefer not to answer'] }),
    ).toMatchObject({ answer: '' });
  });

  it('never reaches the AI, and the disability answer is not used', async () => {
    const imp = fixtureImport();
    const g = mockGateway({});
    const svc = createTailoringService({
      gateway: g.gateway,
      content: { list: () => imp.items, getTemplate: () => ({ template: imp.template, sourceName: 'master.tex', importedAt: '' }) },
      resume: { build: () => Promise.reject(new Error('unused')) },
      getProfile: () => disabled(),
    });
    const r = await svc.answers(fixtureJob(), [{ label: 'Do you need any accommodation for the interview?', required: false, kind: 'text', options: [] }] as never);
    expect(g.mock.calls).toHaveLength(0);
    expect(r.answers).toHaveLength(1);
    expect(r.answers[0]).toMatchObject({ answer: '', origin: 'profile' });
  });
});
