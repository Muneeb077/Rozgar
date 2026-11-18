import { z } from 'zod';
import { IdSchema } from './common';
import { ContentItemIdSchema, ContentSectionSchema } from './content';

/** A (possibly reworded) bullet. `sourceItemId` must reference a real content item. */
export const TailoredBulletSchema = z.object({
  text: z.string().min(1).max(1000),
  sourceItemId: ContentItemIdSchema,
});
export type TailoredBullet = z.infer<typeof TailoredBulletSchema>;

export const TailoredItemSchema = z.object({
  /** The heading item (experience, project, education...) as chosen from the pool. */
  itemId: ContentItemIdSchema,
  bullets: z.array(TailoredBulletSchema).max(20),
});
export type TailoredItem = z.infer<typeof TailoredItemSchema>;

export const TailoredSectionSchema = z.object({
  section: ContentSectionSchema,
  items: z.array(TailoredItemSchema).max(50),
});
export type TailoredSection = z.infer<typeof TailoredSectionSchema>;

/** Ordered sections of item ids + bullets. Rendering order = array order. */
export const TailoredResumeSchema = z.object({
  jobId: IdSchema,
  sections: z.array(TailoredSectionSchema).max(10),
  /** Skills chosen for this job; every entry must exist verbatim in the content pool. */
  skills: z.array(z.string().min(1).max(100)).max(100),
});
export type TailoredResume = z.infer<typeof TailoredResumeSchema>;

export const GROUNDING_ISSUE_KINDS = [
  'missing_source',
  'unknown_source',
  'unsupported_number',
  'unsupported_skill',
  'unsupported_title',
  'unsupported_date',
  'unsupported_claim',
] as const;
export const GroundingIssueKindSchema = z.enum(GROUNDING_ISSUE_KINDS);
export type GroundingIssueKind = z.infer<typeof GroundingIssueKindSchema>;

/** One rejection by the grounding verifier. Rejected bullets fall back to the original wording. */
export const GroundingIssueSchema = z.object({
  kind: GroundingIssueKindSchema,
  /** The claimed source, if any. */
  sourceItemId: ContentItemIdSchema.nullable(),
  /** The rejected model output. */
  text: z.string().max(1000),
  /** The offending token(s), e.g. `40%` or `Kubernetes`. */
  detail: z.string().max(1000),
  resolution: z.enum(['reverted_to_original', 'dropped']),
});
export type GroundingIssue = z.infer<typeof GroundingIssueSchema>;

/** Which part of an application draft an issue belongs to (M3-0c). */
export const GROUNDING_ISSUE_AREAS = ['resume', 'letter', 'answers'] as const;
export const GroundingIssueAreaSchema = z.enum(GROUNDING_ISSUE_AREAS);
export type GroundingIssueArea = z.infer<typeof GroundingIssueAreaSchema>;

/**
 * A grounding issue of a stored application draft (`PreparedApplication.groundingIssues`, M3-0c): the
 * verifier's issue plus the draft part it belongs to. A resume `saveDraft` replaces only the
 * `resume` issues; letter and answer issues are kept.
 */
export const ApplicationGroundingIssueSchema = GroundingIssueSchema.extend({ area: GroundingIssueAreaSchema });
export type ApplicationGroundingIssue = z.infer<typeof ApplicationGroundingIssueSchema>;

/**
 * One kept AI sentence of a cover-letter body or a screening answer and the pool entry/bullet it
 * cites (M3-0c). `citeLabel` is written by code from the cited pool entry (its org or title, plus the
 * bullet's ordinal), never by the AI, e.g. `Lighthouse Data Systems · bullet 2`.
 */
export const DraftSentenceSchema = z.object({
  text: z.string().min(1).max(1000),
  cites: ContentItemIdSchema,
  citeLabel: z.string().min(1).max(200),
});
export type DraftSentence = z.infer<typeof DraftSentenceSchema>;

export const AtsCheckSchema = z.object({
  name: z.string().min(1).max(100),
  passed: z.boolean(),
  detail: z.string().max(2000),
});
export type AtsCheck = z.infer<typeof AtsCheckSchema>;

/** Output of the ATS checker. A PDF with `passed: false` must not be used. */
export const AtsReportSchema = z.object({
  passed: z.boolean(),
  pageCount: z.number().int().min(0),
  checks: z.array(AtsCheckSchema),
});
export type AtsReport = z.infer<typeof AtsReportSchema>;
