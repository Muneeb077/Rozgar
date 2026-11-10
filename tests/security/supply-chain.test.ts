/**
 * Packaging and supply-chain checks (SECURITY §4.10). Static: reads repo files only. Tester B, M0.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

interface LockPkg {
  version?: string;
  resolved?: string;
  integrity?: string;
  dev?: boolean;
  devOptional?: boolean;
  optional?: boolean;
  link?: boolean;
  hasInstallScript?: boolean;
}

const pkg = JSON.parse(read('package.json')) as {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  main: string;
};
const lock = JSON.parse(read('package-lock.json')) as {
  lockfileVersion: number;
  packages: Record<string, LockPkg>;
};

describe('package.json', () => {
  it('pins every dependency to an exact version', () => {
    for (const [name, range] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
      expect(range, name).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });

  it('keeps electron and build tooling out of runtime dependencies', () => {
    for (const name of ['electron', 'electron-builder', 'electron-vite', 'vite', 'react', 'react-dom']) {
      expect(pkg.dependencies[name], name).toBeUndefined();
    }
  });

  it('package.json is not given install hooks of its own', () => {
    const scripts = (JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts;
    for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) expect(scripts[hook]).toBeUndefined();
  });
});

describe('package-lock.json', () => {
  const entries = Object.entries(lock.packages).filter(([k]) => k !== '');

  it('is lockfile v3 and matches package.json exactly', () => {
    expect(lock.lockfileVersion).toBe(3);
    const rootEntry = lock.packages[''] as unknown as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(rootEntry.dependencies).toEqual(pkg.dependencies);
    expect(rootEntry.devDependencies).toEqual(pkg.devDependencies);
  });

  it('every package comes from the npm registry with an sha512 integrity hash', () => {
    for (const [name, p] of entries) {
      if (p.link) continue;
      expect(p.resolved, name).toMatch(/^https:\/\/registry\.npmjs\.org\//);
      expect(p.integrity, name).toMatch(/^sha512-/);
    }
  });

  it('only known dev-only packages have install scripts', () => {
    const withScripts = entries
      .filter(([, p]) => p.hasInstallScript)
      .map(([name, p]) => ({ name: name.replace(/^.*node_modules\//, ''), dev: !!(p.dev || p.devOptional) }));
    for (const s of withScripts) {
      expect(s.dev, `${s.name} runs an install script and ships at runtime`).toBe(true);
      expect(['esbuild', 'electron', 'electron-winstaller', 'fsevents']).toContain(s.name);
    }
  });

  it('runtime (non-dev) closure is exactly zod + drizzle-orm', () => {
    const prod = entries.filter(([, p]) => !p.dev && !p.devOptional).map(([n]) => n.replace(/^node_modules\//, ''));
    expect(prod.sort()).toEqual(['drizzle-orm', 'zod']);
  });
});

describe('electron-builder.yml', () => {
  const yml = read('electron-builder.yml');

  it('packs into asar and only ships the build output', () => {
    expect(yml).toMatch(/^asar: true$/m);
    const files = /^files:\n((?:\s+- .*\n)+)/m.exec(yml)?.[1] ?? '';
    const entries = files.split('\n').map((l) => l.trim().replace(/^- /, '').replace(/^'|'$/g, '')).filter(Boolean);
    expect(entries).toContain('out/**/*');
    expect(entries).toContain('!**/*.map');
    for (const e of entries.filter((x) => !x.startsWith('!'))) {
      expect(e).toMatch(/^(out\/\*\*\/\*|package\.json)$/);
    }
  });

  it('has a reverse-DNS appId and the right product name', () => {
    expect(yml).toMatch(/^appId: [a-z0-9]+(\.[a-z0-9-]+){2,}$/m);
    expect(yml).toMatch(/^productName: Rozgar$/m);
  });

  it('never disables asar or enables unpacked sources', () => {
    expect(yml).not.toMatch(/asarUnpack|asar: false/);
  });
});

describe('build config', () => {
  it('no sourcemaps are configured for any target', () => {
    expect(read('electron.vite.config.ts')).not.toMatch(/sourcemap\s*:\s*(true|'inline'|"inline"|'hidden')/);
  });
});

describe('.gitignore', () => {
  it.each(['node_modules/', 'out/', 'dist/', 'release/', '*.db', '.env*', '.DS_Store', 'test-results/', 'playwright-report/', '*.sqlite', '*.log'])(
    'ignores %s',
    (pattern) => {
      expect(read('.gitignore').split('\n').map((l) => l.trim())).toContain(pattern);
    },
  );
});
