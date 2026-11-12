/**
 * Resume pipeline (M1-3): `.tex` → content items + template → render(selection) → sandboxed compile →
 * PDF → ATS check. No AI here; tailoring (M2) produces the selection.
 */
import type { ContentItem } from '../../shared/contracts/content';
import type { AtsReport } from '../../shared/contracts/tailoring';
import { checkAts, type AtsOptions } from './ats';
import { compileTex, detectTexEngine, type CompileError, type CompileOptions, type DetectOptions, type TexEngine } from './compiler';
import { render, type ResumeSelection } from './renderer';
import type { ResumeTemplate } from './template';

export { importTex, TexImportError, type ImportOptions, type TexImport } from './importer';
export { render, selectAll, type AtsExpectations, type RenderResult, type ResumeSelection } from './renderer';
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
export { checkAts, evaluate as evaluateAts, normalizeText, type AtsOptions } from './ats';
export { extractPdfText, PdfTextError } from './pdf-text';

export type BuildResult =
  | { ok: true; tex: string; pdf: Uint8Array; report: AtsReport; warnings: string[] }
  | { ok: false; tex: string; error: CompileError | { code: 'no_engine'; message: string; logExcerpt: string }; warnings: string[] };

export interface ResumeService {
  /** The detected engine (cached after the first call), or null if none is installed. */
  engine(): Promise<TexEngine | null>;
  /** Render → compile → ATS check. Use the PDF only if `ok && report.passed`. */
  build(template: ResumeTemplate, pool: readonly ContentItem[], selection: ResumeSelection): Promise<BuildResult>;
}

export interface ResumeServiceOptions {
  detect?: DetectOptions;
  compile?: Omit<CompileOptions, 'engine'>;
  ats?: AtsOptions;
}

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
          error: { code: 'no_engine', message: 'no LaTeX engine found (install TeX Live / MacTeX / MiKTeX)', logExcerpt: '' },
        };
      }
      const compiled = await compileTex(rendered.tex, { ...options.compile, engine: found });
      if (!compiled.ok) return { ok: false, tex: rendered.tex, error: compiled.error, warnings: rendered.warnings };
      const report = await checkAts(compiled.pdf, rendered.expectations, options.ats);
      return { ok: true, tex: rendered.tex, pdf: compiled.pdf, report, warnings: rendered.warnings };
    },
  };
}
