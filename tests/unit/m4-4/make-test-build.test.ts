/**
 * M4-4: the test-only unfused build is never written to `release/` or `/Applications`, and the script
 * changes only the inspect fuse.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain ESM script without type declarations
import { makeTestBuild } from '../../../scripts/release/make-test-build.mjs';

const root = join(import.meta.dirname, '..', '..', '..');
const make = makeTestBuild as (app: string, out: string) => Promise<string>;

describe('make-test-build', () => {
  it.each([join(root, 'release'), join(root, 'release', 'x'), '/Applications', '/Applications/Rozgar-test'])('refuses %s', async (out) => {
    await expect(make('/nonexistent/Rozgar.app', out)).rejects.toThrow(/refusing to write the test build/);
  });

  it('flips only EnableNodeCliInspectArguments and keeps the shipped signature shape', () => {
    const src = readFileSync(join(root, 'scripts', 'release', 'make-test-build.mjs'), 'utf8');
    const flips = [...src.matchAll(/\[FuseV1Options\.(\w+)\]:\s*(true|false)/g)].map((m) => `${m[1]}=${m[2]}`);
    expect(flips).toEqual(['EnableNodeCliInspectArguments=true']);
    expect(src).toContain('afterPack.adHocHardenedSignArgs(app, ent)');
    expect(src).not.toMatch(/['"]open['"]|\/Applications\/Rozgar/);
  });
});
