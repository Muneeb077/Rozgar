/** Shared helpers for the resume pipeline tests (M1-3). */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { detectTexEngine, type TexEngine } from '../../src/main/resume/compiler';

export const RESUME_FIXTURES = join(import.meta.dirname, '..', 'fixtures', 'resume');

export function readResumeFixture(name: string): string {
  return readFileSync(join(RESUME_FIXTURES, name), 'utf8');
}

/**
 * The installed TeX engine, or null. Compile tests use `describe.skipIf(!texEngine)` so they are
 * skipped (and reported as skipped) on machines without TeX; on the dev Mac pdflatex exists.
 */
export const texEngine: TexEngine | null = await detectTexEngine();

/** Generous per-test timeout for tests that run pdflatex. */
export const COMPILE_TIMEOUT = 60_000;
