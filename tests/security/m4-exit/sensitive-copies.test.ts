/**
 * M4 exit check, B4-03 variant (B4-X01): the "very high" Profile fields (salary, sponsorship, work
 * authorization, self-ID) are field-encrypted in the Profile (SECURITY §4.1) and exported only in
 * `sensitive/profile.json` (B4-03). But prepare copies them, as Profile-origin screening answers,
 * into the application's draft: the `answer` table (plain column inside SQLCipher, no field
 * encryption) and the export's main `rozgar-export.json` under `applications[].draft.answers`, outside
 * the sensitive section. README.txt only says answers "may repeat some of them".
 *
 * Fixed in M4-F3: every answer is field-encrypted (blob columns, migration 0008; see
 * tests/security/m4-f3/answer-crypto.test.ts) and the export moves answers to sensitive-topic
 * questions to `sensitive/answers.json`.
 */
import { describe, expect, it } from 'vitest';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import { buildExportEntries, EXPORT_JSON_NAME, EXPORT_SENSITIVE_ANSWERS_NAME } from '../../../src/main/db/export';
import { answer as answerTable } from '../../../src/main/db/schema';
import { structuredAnswer } from '../../../src/main/tailoring/answers';
import { defaultProfile, defaultSettings, type Profile } from '../../../src/shared/contracts';

const profile: Profile = {
  ...defaultProfile(),
  workAuthorization: 'employer_work_permit',
  requiresSponsorship: true,
  salary: { min: 98765, max: 123457, period: 'year' } as Profile['salary'],
  selfId: { ...defaultProfile().selfId, gender: 'self_describe', genderSelfDescribe: 'SELFID-exit-7d40' },
};

const QUESTIONS = {
  sponsorship: 'Will you now or in the future require sponsorship for employment visa status?',
  salary: 'What are your salary expectations?',
  gender: 'What is your gender?',
};

describe('B4-X01: sensitive Profile values copied into screening answers', () => {
  it('prepare-time structured answers carry the sensitive Profile values verbatim (the copy exists)', () => {
    expect(structuredAnswer(QUESTIONS.sponsorship, profile)?.answer).toBe('Yes');
    expect(structuredAnswer(QUESTIONS.salary, profile)?.answer).toMatch(/98,?765/);
    expect(structuredAnswer(QUESTIONS.gender, profile)?.answer).toBe('SELFID-exit-7d40');
  });

  it('B4-X01: the answer table stores the answer text and citations as (field-encrypted) blobs', () => {
    const cols = getTableConfig(answerTable).columns.map((c) => `${c.name}:${c.getSQLType()}`);
    expect(cols).toContain('answer:blob');
    expect(cols).toContain('sentences:blob');
  });

  it('B4-X01: rozgar-export.json (outside sensitive/) holds no sensitive Profile value; sensitive/answers.json does', () => {
    const answers = [
      ...Object.values(QUESTIONS).map((q, i) => ({ id: i + 1, applicationId: 1, question: q, answer: structuredAnswer(q, profile)!.answer, origin: 'profile' as const })),
      // A user edit of a sensitive answer stays sensitive; an ordinary answer stays in the main JSON.
      { id: 4, applicationId: 1, question: 'What are your salary expectations?', answer: 'USER-SALARY-55511', origin: 'user' as const },
      { id: 5, applicationId: 1, question: 'Why do you want to join us?', answer: 'PLAIN-ANSWER-why', origin: 'user' as const },
    ];
    const draft = { application: { id: 1, jobId: 1 }, artifacts: [], resume: null, groundingIssues: [], missingSkills: [], coverLetter: null, answers, filledAt: null };
    const entries = buildExportEntries({
      appVersion: '0.1.0',
      now: new Date('2026-11-18T00:00:00Z'),
      settings: defaultSettings(),
      profile,
      content: [],
      template: null,
      applications: [{ draft: draft as never, job: null }],
      trackerFile: null,
      artifactsDir: '/nonexistent-artifacts',
    });
    const main = Buffer.from(entries.find((e) => e.name === EXPORT_JSON_NAME)!.data).toString('utf8');
    expect(main).not.toContain('SELFID-exit-7d40');
    expect(main).not.toMatch(/98,?765/);
    expect(main).not.toContain('USER-SALARY-55511');
    expect(main).toContain('PLAIN-ANSWER-why');
    const json = JSON.parse(main) as { sensitive: { files: string[] }; applications: Array<{ draft: { answers: Array<{ id: number }>; sensitiveAnswerIds: number[] } }> };
    expect(json.sensitive.files).toContain(EXPORT_SENSITIVE_ANSWERS_NAME);
    expect(json.applications[0]!.draft.answers.map((a) => a.id)).toEqual([5]);
    expect(json.applications[0]!.draft.sensitiveAnswerIds).toEqual([1, 2, 3, 4]);
    const sens = JSON.parse(Buffer.from(entries.find((e) => e.name === EXPORT_SENSITIVE_ANSWERS_NAME)!.data).toString('utf8')) as {
      sensitive: boolean;
      applications: Array<{ applicationId: number; answers: Array<{ id: number; answer: string }> }>;
    };
    expect(sens.sensitive).toBe(true);
    expect(sens.applications).toHaveLength(1);
    expect(sens.applications[0]!.answers.map((a) => a.id)).toEqual([1, 2, 3, 4]);
    expect(sens.applications[0]!.answers.map((a) => a.answer)).toContain('SELFID-exit-7d40');
  });
});
