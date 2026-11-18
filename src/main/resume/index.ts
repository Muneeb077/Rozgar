/**
 * Resume pipeline (M1-3): `.tex` → content items + template → render(selection) → sandboxed compile →
 * PDF → ATS check. No AI here; tailoring (M2) produces the selection.
 */
import type { ContentItem } from '../../shared/contracts/content';
import type { AtsReport } from '../../shared/contracts/tailoring';
import { checkAts, checkLetterAts, type AtsOptions } from './ats';
import { renderLetter, type LetterRenderOptions } from './letter';
import { compileTex, detectTexEngine, type CompileError, type CompileOptions, type DetectOptions, type TexEngine } from './compiler';
import { render, type ResumeSelection } from './renderer';
import type { ResumeTemplate } from './template';

export { importTex, TexImportError, type ImportOptions, type TexImport } from './importer';
export { render, renderHeader, selectAll, type AtsExpectations, type RenderResult, type ResumeSelection } from './renderer';
export { escapeLatex, latexUrl, renderInline, stripMarkup } from './latex-escape';
export { poolSkills, skillGroups, splitSkills } from './skills';
export { ResumeTemplateSchema, type ResumeTemplate } from './template';
export {
  compileTex,
  detectTexEngine,
  type CompileError,
  type CompileErrorCode,
  type CompileOptions,
  type CompileResult,
  type TexEngine,
} from './compiler';
export {
  checkAts,
  checkLetterAts,
  evaluate as evaluateAts,
  evaluateLetter,
  normalizeText,
  type AtsOptions,
  type LetterExpectations,
} from './ats';
export { extractPdfText, PdfTextError } from './pdf-text';
export { createPdfHost, extractPdfTextOffThread, resolvePdfWorker, sharedPdfHost, PDF_WORKER_FILE, type PdfHost } from './pdf-host';
export { formatLetterDate, letterParagraphs, renderLetter, type LetterRenderOptions, type LetterRenderResult } from './letter';

export type BuildResult =
  | { ok: true; tex: string; pdf: Uint8Array; report: AtsReport; warnings: string[] }
  | { ok: false; tex: string; error: CompileError | { code: 'no_engine'; message: string; logExcerpt: string }; warnings: string[] };

export interface ResumeService {
  /** The detected engine (cached after the first call), or null if none is installed. */
  engine(): Promise<TexEngine | null>;
  /** Render → compile → ATS check. Use the PDF only if `ok && report.passed`. */
  build(template: ResumeTemplate, pool: readonly ContentItem[], selection: ResumeSelection): Promise<BuildResult>;
  /**
   * Cover letter (M3-0b): fixed letter layout under the master's preamble and header, sandboxed
   * compile, letter ATS check. Use the PDF only if `ok && report.passed`.
   */
  buildLetter(template: ResumeTemplate, pool: readonly ContentItem[], letter: string, options?: LetterRenderOptions): Promise<BuildResult>;
}

export interface ResumeServiceOptions {
  detect?: DetectOptions;
  compile?: Omit<CompileOptions, 'engine'>;
  ats?: AtsOptions;
}

/** Shown in the ATS check when no TeX engine exists (M3-5: says what to install). */
export const NO_ENGINE_MESSAGE =
  'No LaTeX engine found, so the PDF was not built. Rozgar does not include one: install MacTeX or BasicTeX (macOS) or MiKTeX (Windows), which give pdflatex, or Tectonic (brew install tectonic), then restart Rozgar and prepare again.';

export function createResumeService(options: ResumeServiceOptions = {}): ResumeService {
  let cached: Promise<TexEngine | null> | null = null;
  const engine = (): Promise<TexEngine | null> => (cached ??= detectTexEngine(options.detect));
  return {
    engine,
    async build(template, pool, selection) {
      const rendered = render(template, pool, selection);
      const found = await engine();
      if (!found) {
        return {
          ok: false,
          tex: rendered.tex,
          warnings: rendered.warnings,
          error: { code: 'no_engine', message: NO_ENGINE_MESSAGE, logExcerpt: '' },
        };
      }
      const compiled = await compileTex(rendered.tex, { ...options.compile, engine: found });
      if (!compiled.ok) return { ok: false, tex: rendered.tex, error: compiled.error, warnings: rendered.warnings };
      const report = await checkAts(compiled.pdf, rendered.expectations, options.ats);
      return { ok: true, tex: rendered.tex, pdf: compiled.pdf, report, warnings: rendered.warnings };
    },
    async buildLetter(template, pool, letter, letterOptions) {
      const rendered = renderLetter(template, pool, letter, letterOptions);
      const found = await engine();
      if (!found) {
        return {
          ok: false,
          tex: rendered.tex,
          warnings: rendered.warnings,
          error: { code: 'no_engine', message: NO_ENGINE_MESSAGE, logExcerpt: '' },
        };
      }
      const compiled = await compileTex(rendered.tex, { ...options.compile, engine: found });
      if (!compiled.ok) return { ok: false, tex: rendered.tex, error: compiled.error, warnings: rendered.warnings };
      const report = await checkLetterAts(compiled.pdf, rendered.expectations, options.ats);
      return { ok: true, tex: rendered.tex, pdf: compiled.pdf, report, warnings: rendered.warnings };
    },
  };
}
