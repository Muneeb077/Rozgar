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

  // M1-1 adds the SQLCipher driver (SECURITY §4.10: the only native module). It ships N-API prebuilds
  // and has no install script; node-addon-api is its header-only build dependency.
  // M1-3 adds pdfjs-dist (ATS checker, SECURITY §4.8). Its only dependency is the *optional*
  // @napi-rs/canvas (prebuilt per-platform N-API binaries, no install script), used by pdf.js for
  // rendering only; text extraction never loads it.
  // M2-3 adds playwright-core (apply orchestrator, SECURITY §4.6): it drives the user's installed
  // Chrome/Edge (`channel`) over a pipe. It has no dependencies and no install script, never downloads
  // a browser at runtime, and is the same copy @playwright/test (dev) already uses.
  it('runtime (non-dev) closure is exactly zod + drizzle-orm + the SQLCipher driver + pdfjs-dist + playwright-core', () => {
    const prodEntries = entries.filter(([, p]) => !p.dev && !p.devOptional);
    const prod = prodEntries.map(([n]) => n.replace(/^node_modules\//, ''));
    const required = prod.filter((n) => !n.startsWith('@napi-rs/canvas'));
    expect(required.sort()).toEqual([
      'better-sqlite3-multiple-ciphers',
      'drizzle-orm',
      'node-addon-api',
      'pdfjs-dist',
      'playwright-core',
      'zod',
    ]);
    for (const [name, p] of prodEntries.filter(([n]) => n.includes('@napi-rs/canvas'))) {
      expect(p.optional, `${name} must be optional`).toBe(true);
      expect(p.hasInstallScript, name).toBeFalsy();
    }
  });

  it('playwright-core: dependency-free, no install script, one copy shared with @playwright/test', () => {
    const core = lock.packages['node_modules/playwright-core'] as LockPkg & { dependencies?: Record<string, string> };
    expect(core.version).toBe(pkg.dependencies['playwright-core']);
    expect(core.dependencies ?? {}).toEqual({});
    expect(core.hasInstallScript).toBeFalsy();
    const nested = Object.keys(lock.packages).filter((k) => k.endsWith('/playwright-core') && k !== 'node_modules/playwright-core');
    expect(nested).toEqual([]);
    const pw = lock.packages['node_modules/playwright'] as LockPkg & { dependencies?: Record<string, string> };
    expect(pw.dependencies?.['playwright-core']).toBe(core.version);
  });

  it('the unencrypted better-sqlite3 driver is not installed (drizzle is aliased to the SQLCipher build)', () => {
    expect(Object.keys(lock.packages)).not.toContain('node_modules/better-sqlite3');
  });
});

describe('electron-builder.yml', () => {
  const yml = read('electron-builder.yml');

  it('packs into asar and only ships the build output', () => {
    // B4-B08: an asar with smartUnpack off (only native `.node` files outside the archive).
    expect(yml).toMatch(/^asar:\n {2}smartUnpack: false$/m);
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
    expect(yml).not.toMatch(/asar: false|smartUnpack: true/);
    // B4-B08: the only unpack pattern is native binaries; no JavaScript outside the checked archive.
    const unpack = /^asarUnpack:\n((?:\s+- .*\n)+)/m.exec(yml)?.[1] ?? '';
    expect(unpack.split('\n').map((l) => l.trim()).filter(Boolean)).toEqual(["- '**/*.node'"]);
    expect(yml.match(/asarUnpack/g)?.length).toBe(1);
  });

  it('B1-03 (M4-2): the optional pdf.js canvas and type declarations are excluded from the package', () => {
    expect(yml).toContain("  - '!node_modules/@napi-rs/**'");
    expect(yml).toContain("  - '!**/*.{d.ts,d.cts,d.mts}'");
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
