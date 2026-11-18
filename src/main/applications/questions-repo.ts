/**
 * M3-0a: the screening questions captured for an application (`application_question`, B2-11). The
 * application service replaces them after every successful prepare and returns them with the draft
 * (`PreparedApplication.questions`).
 */
import { asc, eq } from 'drizzle-orm';
import { ScreeningQuestionSchema, type ScreeningQuestion } from '../../shared/contracts';
import type { RozgarOrm } from '../db/client';
import { applicationQuestion } from '../db/schema';

export const MAX_STORED_QUESTIONS = 200;

export interface QuestionRepo {
  /** Replaces the application's questions (form order); `[]` clears them. */
  replace(applicationId: number, questions: readonly ScreeningQuestion[]): void;
  /** The stored questions in form order; rows that no longer match the contract are left out. */
  list(applicationId: number): ScreeningQuestion[];
}

export function createQuestionRepo(orm: RozgarOrm): QuestionRepo {
  return {
    replace(applicationId, questions) {
      const valid = questions
        .slice(0, MAX_STORED_QUESTIONS)
        .map((q) => ScreeningQuestionSchema.safeParse(q))
        .flatMap((r) => (r.success ? [r.data] : []));
      orm.transaction(() => {
        orm.delete(applicationQuestion).where(eq(applicationQuestion.applicationId, applicationId)).run();
        if (valid.length === 0) return;
        orm
          .insert(applicationQuestion)
          .values(
            valid.map((q, position) => ({
              applicationId,
              position,
              label: q.label,
              kind: q.kind,
              required: q.required,
              options: q.options ?? null,
            })),
          )
          .run();
      });
    },

    list(applicationId) {
      return orm
        .select()
        .from(applicationQuestion)
        .where(eq(applicationQuestion.applicationId, applicationId))
        .orderBy(asc(applicationQuestion.position))
        .limit(MAX_STORED_QUESTIONS)
        .all()
        .flatMap((r) => {
          const parsed = ScreeningQuestionSchema.safeParse({
            label: r.label,
            kind: r.kind,
            required: r.required,
            ...(r.options ? { options: r.options } : {}),
          });
          return parsed.success ? [parsed.data] : [];
        });
    },
  };
}
