export { INGEST_ERROR_CODES, IngestError, isIngestError, type IngestErrorCode } from './errors';
export { decodeReadme, fetchGithubCandidates, languageShares, nextPageUrl, type GithubIngestOptions } from './github';
export { markdownToText } from './markdown';
export { mergeCandidates, mergeSupplementary, similarity, type IngestCandidates, type MergeOptions, type MergeOutcome } from './merge';
export { fetchPortfolioCandidates, parsePortfolioHtml, type PortfolioIngestOptions } from './portfolio';
export { parseRobots, robotsMatch, type RobotsRules } from './robots';
export { cleanLine, cleanText, safeHttpsUrl } from './sanitize';
export {
  createIngestService,
  readTextFileCapped,
  registerIngestHandlers,
  type ContentStore,
  type IngestHandlerDeps,
  type IngestHttpClient,
  type IngestService,
  type IngestServiceDeps,
} from './service';
export { decodeTextFile, MAX_TEXT_FILE_BYTES, parseTextFileCandidates, TEXT_FILE_EXTENSIONS, type TextFileIngestOptions } from './textfile';
