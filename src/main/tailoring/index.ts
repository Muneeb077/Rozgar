import type { Profile } from '../../shared/contracts/application';
import { buildRedactionRules } from '../llm/redaction-rules';
import type { RedactionRules } from '../llm/redact';

export { classifyQuestion, isMotivationQuestion, isOpenEnded, profileAnswer, structuredAnswer, type AnswerDraft, type StructuredField } from './answers';
export { buildOnePage, MAX_TRIM_ATTEMPTS, trimOnce, type TrimmedBuild } from './build';
export { checkCitedParagraphs, createDraftChecker, type CitedParagraph, type CitedSentence, type DraftCheckInput, type DraftCheckResult, type DraftCheckResultWithSentences } from './draft-check';
export { assembleLetter, framingTitle, letterFraming, motivationParagraph, postingValue, type LetterFraming } from './letter';
export {
  checkRewrite,
  sourceContext,
  verifyTailoring,
  type DraftBullet,
  type DraftItem,
  type DraftSection,
  type GroundingOptions,
  type GroundingResult,
  type TailorDraft,
  type Violation,
} from './grounding';
export { extractNumbers, unsupportedNumbers, type NumClaim } from './numbers';
export { allowedSkills, isSupplementary, poolPlainText, supplementaryPoolText, trustedPoolText } from './pool-context';
export * from './prompts';
export { buildAnswerRequest, buildCoverLetterRequest, buildTailorRequest, questionBlock } from './requests';
export {
  createTailoringService,
  TailoringError,
  type AnswersResult,
  type ApplicationContext,
  type CallOptions,
  type CoverLetterResult,
  type PrepareResult,
  type QuestionInput,
  type TailoringDeps,
  type TailoringService,
  type TailorResult,
} from './service';

/** The gateway's `getRedactionRules` (SECURITY §4.5): the user's own Profile values, read per call. */
export function redactionRulesFrom(getProfile: () => Profile | Promise<Profile>): () => Promise<RedactionRules> {
  return async () => buildRedactionRules(await getProfile());
}
