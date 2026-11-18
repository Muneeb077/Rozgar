/**
 * M4-4: the renderer never imports contract *values* (zod) — only types and the dependency-free
 * `ipc-channels.ts`. zod's object schemas probe `new Function` when they are built, which the renderer's
 * CSP reports as `script-src eval` (seen in the M4 wave-B full e2e run after M4-1's retention panel
 * imported its bounds from `contracts/settings.ts`). The mirrored bounds stay equal to the contract.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as contract from '../../../src/shared/contracts/settings';
import * as mirror from '../../../src/renderer/src/screens/settings/model';

const rendererSrc = join(import.meta.dirname, '..', '..', '..', 'src', 'renderer', 'src');
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : [];
  });
}

describe('renderer: no zod at runtime', () => {
  it.each(files(rendererSrc).map((f) => [f.slice(rendererSrc.length + 1), f]))('%s imports only types from shared/contracts (except ipc-channels)', (_n, f) => {
    const src = readFileSync(f, 'utf8');
    const imports = [...src.matchAll(/^import\s+(type\s+)?[^;]*?from\s+'([^']*shared\/contracts[^']*)';/gms)];
    const values = imports.filter((m) => !m[1] && !m[2]!.endsWith('/ipc-channels')).map((m) => m[0]);
    expect(values).toEqual([]);
    expect(src).not.toMatch(/from 'zod'/);
  });

  it('the mirrored retention bounds equal the contract', () => {
    expect([mirror.MIN_ARTIFACT_RETENTION_DAYS, mirror.MAX_ARTIFACT_RETENTION_DAYS, mirror.DEFAULT_ARTIFACT_RETENTION_DAYS]).toEqual([
      contract.MIN_ARTIFACT_RETENTION_DAYS,
      contract.MAX_ARTIFACT_RETENTION_DAYS,
      contract.DEFAULT_ARTIFACT_RETENTION_DAYS,
    ]);
  });
});
