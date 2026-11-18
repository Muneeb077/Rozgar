/**
 * M4-2 packaging and release integrity (SECURITY §4.4, §4.10): checksums, the asar reader used by
 * the install test, the builder config (ad-hoc signing with the hardened runtime, opt-in Developer
 * ID path, trimmed package), graceful signal shutdown (B2-09) and the LaTeX readiness wording.
 * The packaged app itself is checked by tests/e2e/m4-2-install.spec.ts (opt-in).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { READINESS_MESSAGES } from '../../../src/main/readiness';

const root = join(import.meta.dirname, '..', '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const script = (name: string) => join(root, 'scripts', 'release', name);
const work = mkdtempSync(join(tmpdir(), 'rozgar-m42-sec-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const sums = (dir: string, verify = false) =>
  spawnSync(process.execPath, [script('checksums.mjs'), ...(verify ? ['--verify'] : []), dir], { encoding: 'utf8' });

describe('release checksums (scripts/release/checksums.mjs)', () => {
  const dir = join(work, 'release');
  mkdirSync(dir);
  const dmg = Buffer.from('fake dmg bytes');
  writeFileSync(join(dir, 'Rozgar-0.1.0-arm64.dmg'), dmg);
  writeFileSync(join(dir, 'Rozgar-0.1.0-arm64.dmg.blockmap'), 'map');
  writeFileSync(join(dir, 'latest-mac.yml'), 'version: 0.1.0\n');
  writeFileSync(join(dir, 'builder-debug.yml'), 'not an artifact');

  it('writes shasum-compatible lines for every artifact (dmg, blockmap, latest-mac.yml), nothing else', () => {
    expect(sums(dir).status).toBe(0);
    const text = readFileSync(join(dir, 'SHA256SUMS'), 'utf8');
    expect(text).toBe(
      [`${sha(dmg)}  Rozgar-0.1.0-arm64.dmg`, `${sha('map')}  Rozgar-0.1.0-arm64.dmg.blockmap`, `${sha('version: 0.1.0\n')}  latest-mac.yml`].join('\n') + '\n',
    );
    if (process.platform === 'darwin') expect(execFileSync('/usr/bin/shasum', ['-a', '256', '-c', 'SHA256SUMS'], { cwd: dir, encoding: 'utf8' })).toContain('Rozgar-0.1.0-arm64.dmg: OK');
  });

  it('verifies, and fails on a tampered, missing or unlisted artifact', () => {
    expect(sums(dir, true).status).toBe(0);
    writeFileSync(join(dir, 'Rozgar-0.1.0-arm64.dmg'), 'tampered');
    const bad = sums(dir, true);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('Rozgar-0.1.0-arm64.dmg: checksum mismatch');
    writeFileSync(join(dir, 'Rozgar-0.1.0-arm64.dmg'), dmg);
    writeFileSync(join(dir, 'Rozgar-0.1.0-x64.dmg'), 'extra');
    expect(sums(dir, true).stderr).toContain('Rozgar-0.1.0-x64.dmg: not listed');
    rmSync(join(dir, 'Rozgar-0.1.0-x64.dmg'));
    rmSync(join(dir, 'latest-mac.yml'));
    expect(sums(dir, true).stderr).toContain('latest-mac.yml: listed but missing');
  });

  it('refuses a malformed sums file and an empty release dir', () => {
    writeFileSync(join(dir, 'SHA256SUMS'), 'deadbeef  ../etc/passwd\n');
    expect(sums(dir, true).status).toBe(1);
    const empty = join(work, 'empty');
    mkdirSync(empty);
    expect(sums(empty).status).not.toBe(0);
  });
});

describe('asar reader (scripts/release/asar.mjs)', () => {
  /** Builds an asar like @electron/asar does: pickle(header size) + pickle(JSON string) + data. */
  function makeAsar(file: string, files: Record<string, string>, unpacked: string[] = []): void {
    const tree: { files: Record<string, unknown> } = { files: {} };
    const chunks: Buffer[] = [];
    let offset = 0;
    for (const [p, content] of Object.entries(files)) {
      const parts = p.split('/');
      let node = tree;
      for (const dirName of parts.slice(0, -1)) node = (node.files[dirName] ??= { files: {} }) as typeof tree;
      const b = Buffer.from(content);
      if (unpacked.includes(p)) {
        node.files[parts.at(-1)!] = { size: b.length, unpacked: true };
        mkdirSync(join(`${file}.unpacked`, ...parts.slice(0, -1)), { recursive: true });
        writeFileSync(join(`${file}.unpacked`, ...parts), b);
      } else {
        node.files[parts.at(-1)!] = { size: b.length, offset: String(offset) };
        chunks.push(b);
        offset += b.length;
      }
    }
    const json = Buffer.from(JSON.stringify(tree));
    const pad = (4 - (json.length % 4)) % 4;
    const headerPickle = Buffer.alloc(8 + json.length + pad);
    headerPickle.writeUInt32LE(4 + json.length + pad, 0);
    headerPickle.writeUInt32LE(json.length, 4);
    json.copy(headerPickle, 8);
    const sizePickle = Buffer.alloc(8);
    sizePickle.writeUInt32LE(4, 0);
    sizePickle.writeUInt32LE(headerPickle.length, 4);
    writeFileSync(file, Buffer.concat([sizePickle, headerPickle, ...chunks]));
  }

  it('lists and extracts packed and unpacked files', () => {
    const file = join(work, 'app.asar');
    makeAsar(file, { 'out/main/index.js': 'main();', 'package.json': '{}', 'node_modules/x/x.node': 'NATIVE' }, ['node_modules/x/x.node']);
    const list = JSON.parse(execFileSync(process.execPath, [script('asar.mjs'), 'list', file], { encoding: 'utf8' })) as { path: string; unpacked: boolean }[];
    expect(list.map((e) => [e.path, e.unpacked])).toEqual([
      ['out/main/index.js', false],
      ['package.json', false],
      ['node_modules/x/x.node', true],
    ]);
    const dest = join(work, 'x');
    execFileSync(process.execPath, [script('asar.mjs'), 'extract', file, dest]);
    expect(readFileSync(join(dest, 'out', 'main', 'index.js'), 'utf8')).toBe('main();');
    expect(readFileSync(join(dest, 'node_modules', 'x', 'x.node'), 'utf8')).toBe('NATIVE');
  });

  it('refuses an entry that escapes the destination', () => {
    const file = join(work, 'evil.asar');
    makeAsar(file, { '../escaped.txt': 'x' });
    const r = spawnSync(process.execPath, [script('asar.mjs'), 'extract', file, join(work, 'evil-out')], { encoding: 'utf8' });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('escapes the destination');
  });
});

describe('electron-builder.yml (M4-2)', () => {
  const yml = read('electron-builder.yml');

  it('ad hoc by default: identity null, no notarization, hardened runtime on, after-pack signs', () => {
    expect(yml).toMatch(/^ {2}identity: null$/m);
    expect(yml).toMatch(/^ {2}notarize: false$/m);
    expect(yml).toMatch(/^ {2}hardenedRuntime: true$/m);
    expect(yml).toMatch(/^afterPack: build\/after-pack\.cjs$/m);
    expect(yml).not.toMatch(/^\s*(cscLink|cscKeyPassword|appleId|appleIdPassword|teamId|apiKey)\s*:/im);
  });

  it('the Developer ID entitlements file equals the ad-hoc entitlements (no DYLD, no get-task-allow)', () => {
    const hook = createRequire(import.meta.url)(join(root, 'build', 'after-pack.cjs')) as {
      HARDENED_ENTITLEMENTS: Record<string, boolean>;
      entitlementsPlist(e: Record<string, boolean>): string;
    };
    expect(yml).toMatch(/^ {2}entitlements: build\/entitlements\.mac\.plist$/m);
    expect(yml).toMatch(/^ {2}entitlementsInherit: build\/entitlements\.mac\.plist$/m);
    const plist = read('build/entitlements.mac.plist');
    expect(plist).toBe(hook.entitlementsPlist(hook.HARDENED_ENTITLEMENTS));
    expect(plist).not.toMatch(/allow-dyld-environment-variables|get-task-allow|com\.apple\.security\.(network|files|device)/);
  });

  it('keeps both mac architectures configured', () => {
    expect(yml).toMatch(/- target: dmg\n\s+arch: \[arm64, x64\]/);
  });

  it('trims the package: canvas (B1-03), typings, TS sources, other-platform prebuilds, viewers', () => {
    for (const p of [
      "'!**/*.map'",
      "'!**/*.{d.ts,d.cts,d.mts}'",
      "'!node_modules/@napi-rs/**'",
      "'!node_modules/zod/src/**'",
      "'!node_modules/better-sqlite3-multiple-ciphers/prebuilds/!(${platform}-${arch}).node'",
      "'!node_modules/pdfjs-dist/{build,web,image_decoders,types}/**'",
      "'!node_modules/playwright-core/lib/vite/**'",
    ]) {
      expect(yml).toContain(`  - ${p}`);
    }
    // pdf.js' legacy Node build (what pdf-text.ts imports) must stay.
    expect(read('src/main/resume/pdf-text.ts')).toContain("from 'pdfjs-dist/legacy/build/pdf.mjs'");
    expect(yml).not.toMatch(/!node_modules\/pdfjs-dist\/legacy\/build\/\*\*/);
  });
});

describe('dist:mac (scripts/release/dist-mac.mjs)', () => {
  type DistMac = { builderArgs: (arch: string, out: string, env: Record<string, string | undefined>) => string[] };
  const load = async () => (await import(pathToFileURL(script('dist-mac.mjs')).href)) as DistMac;

  it('builds ad hoc unless ROZGAR_MAC_IDENTITY is set; notarizes only with an identity and ROZGAR_MAC_NOTARIZE=1', async () => {
    const { builderArgs } = await load();
    expect(builderArgs('arm64', '/t/out', {})).toEqual(['--mac', 'dmg', '--arm64', '--publish', 'never', '-c.directories.output=/t/out']);
    expect(builderArgs('arm64', '/t/out', { ROZGAR_MAC_NOTARIZE: '1' }).join(' ')).not.toMatch(/identity|notarize/);
    const signed = builderArgs('x64', '/t/out', { ROZGAR_MAC_IDENTITY: 'Developer ID Application: X (TEAM123456)', ROZGAR_MAC_NOTARIZE: '1' });
    expect(signed).toContain('-c.mac.identity=Developer ID Application: X (TEAM123456)');
    expect(signed).toContain('-c.mac.notarize=true');
    expect(signed).toContain('--publish');
  });

  it('package.json wires the release scripts (no install hooks)', () => {
    const scripts = (JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts;
    expect(scripts['dist:mac']).toBe('npm run build && node scripts/release/dist-mac.mjs');
    expect(scripts['release:checksums']).toBe('node scripts/release/checksums.mjs');
    expect(scripts['release:install-test']).toBe('node scripts/release/install-test.mjs');
  });

  it('release scripts never use a shell or touch /Applications', () => {
    for (const f of ['dist-mac.mjs', 'install-test.mjs', 'checksums.mjs', 'asar.mjs']) {
      const src = readFileSync(script(f), 'utf8');
      expect(src, f).not.toMatch(/\bshell:\s*true|\bexecSync\(|\/bin\/(ba|z)?sh\b/);
      expect(src.replace(/\/\*[\s\S]*?\*\//g, ''), f).not.toMatch(/['"]\/Applications/);
    }
    const it = readFileSync(script('install-test.mjs'), 'utf8');
    expect(it).toContain("'-nobrowse', '-readonly'");
    expect(it).toMatch(/delete-generic-password', '-s', 'rozgar Safe Storage'/);
    expect(it).toMatch(/hdiutil', \['detach'/);
  });
});

describe('B2-09: SIGTERM / SIGINT shut down gracefully', () => {
  const main = read('src/main/index.ts');
  it('handles both signals after ready, stops services, closes the DB, exits 0, with a hard-exit fallback', () => {
    expect(main).toMatch(/process\.on\('SIGTERM', onShutdownSignal\)/);
    expect(main).toMatch(/process\.on\('SIGINT', onShutdownSignal\)/);
    const block = main.slice(main.indexOf('const onShutdownSignal'));
    expect(block).toMatch(/setTimeout\(\(\) => \{[\s\S]*?app\.exit\(1\)/);
    // B4-B06: after a wipe in progress (if any), then stopServices, then exit.
    expect(block).toMatch(/\.then\(\(\) => stopServices\(\)\)\s*\.finally\(/);
    expect(block).toMatch(/core\?\.close\(\)/);
    expect(block).toMatch(/app\.exit\(0\)/);
    // Before ready: an early handler exits; it is swapped for the shutdown handler once ready.
    expect(main).toMatch(/process\.on\('SIGTERM', onEarlySignal\)/);
    expect(main).toMatch(/process\.off\('SIGTERM', onEarlySignal\)/);
  });

  it('macOS window restoration is off, so no "reopen windows?" alert can stall start-up', () => {
    expect(main).toMatch(/systemPreferences\.registerDefaults\(\{ ApplePersistenceIgnoreState: true, NSQuitAlwaysKeepsWindows: false \}\)/);
    // Registered at top level (before ready), not inside a whenReady callback.
    expect(main).toMatch(/^ {2}if \(process\.platform === 'darwin'\) systemPreferences\.registerDefaults\(/m);
  });
});

describe('LaTeX is not bundled: the readiness notice says what to install', () => {
  it('names pdflatex (preferred), MacTeX/BasicTeX/MiKTeX and brew install tectonic', () => {
    const m = READINESS_MESSAGES.tex;
    expect(m).toContain('does not include one');
    expect(m).toMatch(/MacTeX or BasicTeX/);
    expect(m).toMatch(/pdflatex \(preferred\)/);
    expect(m).toContain('brew install tectonic');
    const firstRun = read('docs/setup/FIRST-RUN.md');
    expect(firstRun).toContain('Rozgar does not include one');
    expect(firstRun).toContain('brew install tectonic');
  });

  it('INSTALL.md explains checksum, drag to Applications, right-click Open once, prerequisites', () => {
    const install = read('docs/setup/INSTALL.md');
    for (const s of ['shasum -a 256 -c --ignore-missing SHA256SUMS', 'Applications', 'right-click', 'Open', 'pdflatex', 'Chrome']) expect(install).toContain(s);
    const signing = read('docs/setup/SIGNING.md');
    for (const s of ['ROZGAR_MAC_IDENTITY', 'ROZGAR_MAC_NOTARIZE', 'ad hoc']) expect(signing).toContain(s);
  });
});
