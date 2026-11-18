import { z } from 'zod';
import { HttpsUrlSchema, IdSchema, IsoDateTimeSchema, ProvinceSchema, ShortTextSchema } from './common';
import { ApplicationGroundingIssueSchema, AtsReportSchema, DraftSentenceSchema, TailoredResumeSchema } from './tailoring';

/** How an application is delivered. Workday/LinkedIn/Indeed are `prepare_only`. */
export const CHANNELS = ['ats_form', 'email', 'prepare_only'] as const;
export const ChannelSchema = z.enum(CHANNELS);
export type Channel = z.infer<typeof ChannelSchema>;

/**
 * Lowercase values are internal pipeline states; capitalized values are the tracker dropdown
 * values that the user may also set in Tracker.xlsx (SYSTEM_DESIGN §2, Tracker sync).
 */
export const APPLICATION_STATUSES = [
  'queued',
  'prepared',
  'filled',
  'Applied',
  'Interview',
  'Rejected',
  'Offer',
  'Withdrawn',
  'No response',
] as const;
export const ApplicationStatusSchema = z.enum(APPLICATION_STATUSES);
export type ApplicationStatus = z.infer<typeof ApplicationStatusSchema>;

/** Statuses written to / read back from the tracker's Status dropdown. */
export const TRACKER_STATUSES = [
  'Applied',
  'Interview',
  'Rejected',
  'Offer',
  'Withdrawn',
  'No response',
] as const satisfies readonly ApplicationStatus[];

export const ApplicationSchema = z.object({
  id: IdSchema,
  jobId: IdSchema,
  channel: ChannelSchema,
  status: ApplicationStatusSchema,
  preparedAt: IsoDateTimeSchema.nullable(),
  appliedAt: IsoDateTimeSchema.nullable(),
  /** The "Rozgar ID" column in Tracker.xlsx; null until a row is written. */
  trackerRowId: z.string().max(100).nullable(),
  /**
   * Draft revision (M3-0b approval gate): 0 before the first prepare; every successful prepare and
   * every `saveDraft` adds 1 (and clears the approval).
   */
  revision: z.number().int().min(0),
  /**
   * The revision the user approved with `applications.approve`; null = not approved. `fill` (browser
   * form or Gmail draft) runs only when this equals `revision`.
   */
  approvedRevision: z.number().int().min(0).nullable(),
});
export type Application = z.infer<typeof ApplicationSchema>;

export const ANSWER_ORIGINS = ['profile', 'ai_draft', 'user'] as const;
export const AnswerOriginSchema = z.enum(ANSWER_ORIGINS);
export type AnswerOrigin = z.infer<typeof AnswerOriginSchema>;

/** A screening question answer. Structured fields always come from `profile`, never the AI. */
export const ScreeningAnswerSchema = z.object({
  id: IdSchema,
  applicationId: IdSchema,
  question: z.string().min(1).max(2000),
  answer: z.string().max(10_000),
  origin: AnswerOriginSchema,
  /**
   * M3-0c: the kept AI sentences of an `ai_draft` answer, in order, with their citations. Absent for
   * Profile / saved answers and after the user edits the answer (the text is then the user's own).
   */
  sentences: z.array(DraftSentenceSchema).max(200).optional(),
});
export type ScreeningAnswer = z.infer<typeof ScreeningAnswerSchema>;

export const ARTIFACT_KINDS = ['resume_pdf', 'resume_tex', 'cover_letter_pdf', 'cover_letter_txt'] as const;
export const ArtifactKindSchema = z.enum(ARTIFACT_KINDS);
export type ArtifactKind = z.infer<typeof ArtifactKindSchema>;

/** A generated file (SYSTEM_DESIGN §4 ARTIFACT). `path` is inside the app-data directory. */
export const ArtifactSchema = z.object({
  id: IdSchema,
  applicationId: IdSchema,
  kind: ArtifactKindSchema,
  path: z.string().min(1).max(1000),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  atsReport: AtsReportSchema.nullable(),
});
export type Artifact = z.infer<typeof ArtifactSchema>;

/** How a captured screening question is answered on the form (M3-0a). */
export const SCREENING_QUESTION_KINDS = ['text', 'textarea', 'select', 'multiselect', 'boolean', 'file', 'number'] as const;
export const ScreeningQuestionKindSchema = z.enum(SCREENING_QUESTION_KINDS);
export type ScreeningQuestionKind = z.infer<typeof ScreeningQuestionKindSchema>;

/**
 * A screening question read from the posting's application form before prepare (M3-0a, B2-11):
 * Greenhouse/Ashby APIs, Lever's public apply page. Standard identity fields (name, email, phone,
 * resume, cover letter, links) are left out: the filler handles them. Public posting data, untrusted:
 * render as text only.
 */
export const ScreeningQuestionSchema = z.object({
  label: z.string().min(1).max(2000),
  kind: ScreeningQuestionKindSchema,
  required: z.boolean(),
  /** Choices of a `select` / `multiselect` question, in form order. */
  options: z.array(z.string().min(1).max(500)).max(200).optional(),
});
export type ScreeningQuestion = z.infer<typeof ScreeningQuestionSchema>;

/** Output of `applications.prepare`: everything the user reviews before approving. */
export const PreparedApplicationSchema = z.object({
  application: ApplicationSchema,
  resume: TailoredResumeSchema,
  /** M3-0c: each issue carries the draft part it belongs to (`resume` / `letter` / `answers`). */
  groundingIssues: z.array(ApplicationGroundingIssueSchema),
  atsReport: AtsReportSchema,
  coverLetter: z.string().max(20_000),
  /**
   * M3-0c: the kept AI body sentences of the cover letter, in order, with their citations (the
   * salutation, opening, relocation line, motivation and closing are code-written and not listed).
   * Empty after the user edits the letter (the text is then the user's own) or when no body survived.
   */
  letterSentences: z.array(DraftSentenceSchema).max(200),
  answers: z.array(ScreeningAnswerSchema),
  artifacts: z.array(ArtifactSchema),
  missingSkills: z.array(z.string().max(100)),
  /**
   * M3-0a: the screening questions captured from the posting's form before prepare. Empty when the
   * host is unsupported or capture failed: the questions are then matched at fill time.
   */
  questions: z.array(ScreeningQuestionSchema).max(200),
});
export type PreparedApplication = z.infer<typeof PreparedApplicationSchema>;

/**
 * `applications.saveDraft` edits (B0-A02): the user's changes to a prepared application before `fill`.
 * Main re-runs the grounding verifier on the resume, re-renders the artifacts, re-runs the ATS check
 * and returns the updated `PreparedApplication`. Edited answers get `origin: 'user'`. Letter and
 * answer text the user types is the user's own: it is stored without the grounding checker, and its
 * stored citations are cleared (M3-0c).
 */
export const ApplicationDraftEditsSchema = z
  .object({
    resume: TailoredResumeSchema,
    coverLetter: z.string().max(20_000),
    answers: z
      .array(z.object({ id: IdSchema, answer: z.string().max(10_000) }).strict())
      .max(200),
  })
  .partial()
  .strict()
  .refine((e) => e.resume !== undefined || e.coverLetter !== undefined || e.answers !== undefined, {
    message: 'nothing to save',
  });
export type ApplicationDraftEdits = z.infer<typeof ApplicationDraftEditsSchema>;

export const SaveDraftInputSchema = z
  .object({ applicationId: IdSchema, edits: ApplicationDraftEditsSchema })
  .strict();
export type SaveDraftInput = z.infer<typeof SaveDraftInputSchema>;

/**
 * Steps of `applications.prepare` (M3-0c), reported by `applications.prepareStatus` in this run order:
 * `questions` (form questions captured), `score`, `tailor` (AI), `ground` (verifier), `render` (resume
 * render + compile + ATS check, one-page trim), `letter` (AI body + checks), `answers` (AI drafts +
 * checks), `ats` (cover-letter PDF compile + letter ATS check, files written).
 */
export const PREPARE_STEPS = ['score', 'tailor', 'ground', 'render', 'ats', 'letter', 'answers', 'questions'] as const;
export const PrepareStepSchema = z.enum(PREPARE_STEPS);
export type PrepareStep = z.infer<typeof PrepareStepSchema>;

/** Output of `applications.prepareStatus` (M3-0c, polled; no push events). */
export const PrepareStatusSchema = z
  .object({
    running: z.boolean(),
    step: PrepareStepSchema.nullable(),
    startedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type PrepareStatus = z.infer<typeof PrepareStatusSchema>;

export const FILL_OUTCOMES = ['browser_filled', 'gmail_draft_created', 'prepare_only'] as const;

/** Output of `applications.fill`. The orchestrator never submits; the user clicks Submit. */
export const FillResultSchema = z.object({
  application: ApplicationSchema,
  outcome: z.enum(FILL_OUTCOMES),
  /** Human-readable note, e.g. fields that could not be filled. */
  detail: z.string().max(2000).nullable(),
});
export type FillResult = z.infer<typeof FillResultSchema>;

export const ApplicationListItemSchema = z.object({
  application: ApplicationSchema,
  jobTitle: ShortTextSchema,
  companyName: ShortTextSchema,
  jobUrl: HttpsUrlSchema,
});
export type ApplicationListItem = z.infer<typeof ApplicationListItemSchema>;

// ---------------------------------------------------------------------------------------------
// Profile (structured screening answers)
// ---------------------------------------------------------------------------------------------

export const WORK_AUTHORIZATIONS = [
  'citizen',
  'permanent_resident',
  'open_work_permit',
  'employer_work_permit',
  'study_permit',
  'other',
  'prefer_not',
] as const;

export const YesNoPreferNotSchema = z.enum(['yes', 'no', 'prefer_not']);
export type YesNoPreferNot = z.infer<typeof YesNoPreferNotSchema>;

/** Voluntary self-identification. Every field defaults to `prefer_not`. */
export const SelfIdSchema = z.object({
  gender: z.enum(['woman', 'man', 'non_binary', 'self_describe', 'prefer_not']).default('prefer_not'),
  genderSelfDescribe: z.string().max(100).nullable().default(null),
  indigenous: YesNoPreferNotSchema.default('prefer_not'),
  visibleMinority: YesNoPreferNotSchema.default('prefer_not'),
  disability: YesNoPreferNotSchema.default('prefer_not'),
  veteran: YesNoPreferNotSchema.default('prefer_not'),
});
export type SelfId = z.infer<typeof SelfIdSchema>;

export const SalaryRangeSchema = z
  .object({
    min: z.number().int().min(0).max(10_000_000),
    max: z.number().int().min(0).max(10_000_000),
    currency: z.literal('CAD'),
    period: z.enum(['year', 'hour']),
  })
  .refine((s) => s.max >= s.min, { message: 'max must be >= min' });
export type SalaryRange = z.infer<typeof SalaryRangeSchema>;

export const ProfileSchema = z.object({
  contact: z
    .object({
      firstName: z.string().max(100).default(''),
      lastName: z.string().max(100).default(''),
      email: z.union([z.email().max(320), z.literal('')]).default(''),
      phone: z.string().max(40).default(''),
      city: z.string().max(100).default(''),
      province: ProvinceSchema.nullable().default(null),
    })
    .prefault({}),
  workAuthorization: z.enum(WORK_AUTHORIZATIONS).default('prefer_not'),
  /** Null = not answered yet (the filler leaves the field for the user). */
  requiresSponsorship: z.boolean().nullable().default(null),
  salary: SalaryRangeSchema.nullable().default(null),
  /** Free text such as "2 weeks". */
  noticePeriod: z.string().max(100).default(''),
  relocation: z
    .object({
      willing: z.boolean().nullable().default(null),
      locations: z.array(z.string().max(100)).max(50).default([]),
    })
    .prefault({}),
  links: z
    .object({
      linkedin: HttpsUrlSchema.nullable().default(null),
      github: HttpsUrlSchema.nullable().default(null),
      portfolio: HttpsUrlSchema.nullable().default(null),
      other: z.array(HttpsUrlSchema).max(10).default([]),
    })
    .prefault({}),
  selfId: SelfIdSchema.prefault({}),
  /** Reusable answers to recurring questions, maintained by the user. */
  savedAnswers: z
    .array(z.object({ question: z.string().min(1).max(2000), answer: z.string().max(10_000) }))
    .max(200)
    .default([]),
  /**
   * The user's own motivation text for cover letters (round 5, user decision 2026-11-17). Code inserts
   * it verbatim (or trimmed at a sentence boundary) as the letter's motivation paragraph; the AI never
   * writes motivation. Empty = no motivation paragraph.
   */
  letterMotivation: z.string().max(1500).default(''),
});
export type Profile = z.infer<typeof ProfileSchema>;
/** Profile shape accepted before defaults are applied. */
export type ProfileInput = z.input<typeof ProfileSchema>;

/**
 * `profile.set` replaces the given top-level fields only. Top-level defaults are unwrapped so that an
 * omitted field stays omitted (zod applies inner defaults inside `.partial()`).
 */
const P = ProfileSchema.shape;
export const ProfilePatchSchema = z
  .object({
    contact: P.contact.unwrap(),
    workAuthorization: P.workAuthorization.unwrap(),
    requiresSponsorship: P.requiresSponsorship.unwrap(),
    salary: P.salary.unwrap(),
    noticePeriod: P.noticePeriod.unwrap(),
    relocation: P.relocation.unwrap(),
    links: P.links.unwrap(),
    selfId: P.selfId.unwrap(),
    savedAnswers: P.savedAnswers.unwrap(),
    letterMotivation: P.letterMotivation.unwrap(),
  })
  .partial()
  .strict();
export type ProfilePatch = z.infer<typeof ProfilePatchSchema>;

/** A profile with every default applied. */
export function defaultProfile(): Profile {
  return ProfileSchema.parse({});
}
