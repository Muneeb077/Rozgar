/**
 * M4-F2, B4-04: the Rozgar browser keeps no site data or form/session state after a fill session.
 * Fake Playwright context/pages (no browser is started): the CDP clearing on tab close and on close,
 * closing the browser with the last tab, and the on-disk scrub of the profile after the browser exits,
 * at host creation and before every launch. The real-Chrome check is tests/e2e/m4-3-at-rest.spec.ts.
 */
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import type { BrowserContext } from 'playwright-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyProfileDir, createBrowserHost, KEPT_PROFILE_FILES, scrubBrowserProfile } from '../../../src/main/apply/browser';

const PII = ['Jordan Testperson', 'jordan.testperson@example.com', '+1 416 555 0137'];

let dir: string;
let profile: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rozgar-m4-f2-browser-'));
  profile = applyProfileDir(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const walk = (d: string): string[] => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)])) : []);
const leaks = () => walk(profile).flatMap((f) => PII.filter((n) => readFileSync(f).includes(Buffer.from(n))).map((n) => `${relative(profile, f)}: ${n}`));

/** What Chrome leaves in a profile after a fill: session restore, autofill, history, storage, cache, cookies. */
function writeUsedProfile(): void {
  const put = (rel: string, text: string) => {
    mkdirSync(join(profile, rel, '..'), { recursive: true });
    writeFileSync(join(profile, rel), text);
  };
  put('Local State', '{"user_experience_metrics":{"reporting_enabled":false}}');
  put('CertificateRevocation/9999/crl-set', 'component data');
  put('Default/Preferences', '{"autofill":{"enabled":false}}');
  put('Default/Secure Preferences', '{}');
  put('Default/Sessions/Session_13400000000000000', `form state ${PII[0]} ${PII[1]}`);
  put('Default/Sessions/Tabs_13400000000000000', `tab ${PII[1]}`);
  put('Default/Current Session', PII[0]!);
  put('Default/Last Tabs', PII[1]!);
  put('Default/Web Data', `autofill ${PII[2]}`);
  put('Default/History', 'https://job-boards.greenhouse.io/x/jobs/1');
  put('Default/Local Storage/leveldb/000003.log', PII[1]!);
  put('Default/Session Storage/000003.log', PII[0]!);
  put('Default/IndexedDB/https_job-boards.greenhouse.io_0.indexeddb.leveldb/000003.log', PII[2]!);
  put('Default/Cache/Cache_Data/data_1', PII[0]!);
  put('Default/Network/Cookies', `session ${PII[1]}`);
  put('Default/Service Worker/Database/000003.log', 'sw');
  put('Profile 1/Sessions/Session_1', PII[0]!);
  put('Profile 1/Preferences', '{}');
}

describe('scrubBrowserProfile', () => {
  it('deletes every site-data and session file of every profile, keeping only the preference files and browser-wide data', () => {
    writeUsedProfile();
    expect(leaks().length).toBeGreaterThan(5);
    const removed = scrubBrowserProfile(profile);
    expect(removed).toEqual(expect.arrayContaining([join('Default', 'Sessions'), join('Default', 'Web Data'), join('Default', 'Network'), join('Profile 1', 'Sessions')]));
    expect(readdirSync(join(profile, 'Default')).sort()).toEqual([...KEPT_PROFILE_FILES].sort());
    expect(readdirSync(join(profile, 'Profile 1'))).toEqual(['Preferences']);
    // Browser-wide state (privacy Local State, the CRLSet component) stays.
    expect(existsSync(join(profile, 'Local State'))).toBe(true);
    expect(existsSync(join(profile, 'CertificateRevocation', '9999', 'crl-set'))).toBe(true);
    expect(leaks()).toEqual([]);
  });

  it('is a no-op on a missing or empty profile and is idempotent', () => {
    expect(scrubBrowserProfile(join(dir, 'missing'))).toEqual([]);
    writeUsedProfile();
    scrubBrowserProfile(profile);
    expect(scrubBrowserProfile(profile)).toEqual([]);
  });

  it('keeps nothing in a profile folder that has no preference files', () => {
    mkdirSync(join(profile, 'Default', 'Sessions'), { recursive: true });
    writeFileSync(join(profile, 'Default', 'Sessions', 'Session_1'), PII[0]!);
    scrubBrowserProfile(profile);
    expect(readdirSync(join(profile, 'Default'))).toEqual([]);
  });
});

// --- Fake Playwright ------------------------------------------------------------------------------

interface CdpCall {
  method: string;
  params?: unknown;
}

class FakePage extends EventEmitter {
  closed = false;
  private current = 'about:blank';
  readonly frame = { url: () => this.current };
  constructor(private readonly ctx: FakeContext) {
    super();
  }
  url() {
    return this.current;
  }
  mainFrame() {
    return this.frame;
  }
  isClosed() {
    return this.closed;
  }
  setDefaultTimeout() {}
  bringToFront() {
    return Promise.resolve();
  }
  goto(url: string) {
    this.current = url;
    this.emit('framenavigated', this.frame);
    return Promise.resolve(null);
  }
  /** An embedded frame of another site (e.g. a Greenhouse iframe on a company page). */
  subframe(url: string) {
    this.emit('framenavigated', { url: () => url });
  }
  /** The user closes the tab. */
  userClose() {
    this.closed = true;
    this.ctx.list = this.ctx.list.filter((p) => p !== this);
    this.emit('close', this);
  }
}

class FakeContext extends EventEmitter {
  list: FakePage[] = [];
  cdp: CdpCall[] = [];
  closedAt: number | null = null;
  /** Profile contents at the moment the browser closed (the scrub must come after it). */
  sessionsAtClose: boolean | null = null;
  constructor(private readonly profileDir: string) {
    super();
    this.list.push(new FakePage(this));
  }
  pages() {
    return this.list.filter((p) => !p.closed);
  }
  newPage() {
    const p = new FakePage(this);
    this.list.push(p);
    this.emit('page', p);
    return Promise.resolve(p);
  }
  newCDPSession() {
    return Promise.resolve({
      send: (method: string, params?: unknown) => {
        this.cdp.push(params === undefined ? { method } : { method, params });
        return Promise.resolve({});
      },
      detach: () => Promise.resolve(),
    });
  }
  close() {
    this.sessionsAtClose = existsSync(join(this.profileDir, 'Default', 'Sessions'));
    this.closedAt = this.cdp.length;
    for (const p of this.list) p.closed = true;
    this.emit('close', this);
    return Promise.resolve();
  }
  /** The user quits the browser (Cmd+Q): Chrome wrote its session files, then the connection closes. */
  userQuit() {
    mkdirSync(join(this.profileDir, 'Default', 'Sessions'), { recursive: true });
    writeFileSync(join(this.profileDir, 'Default', 'Sessions', 'Session_2'), PII[0]!);
    for (const p of this.list) p.closed = true;
    this.emit('close', this);
  }
}

function hostWithFake() {
  const contexts: FakeContext[] = [];
  const host = createBrowserHost({
    userData: dir,
    channels: ['chrome'],
    launch: (p) => {
      // Chrome writes session state while it runs.
      mkdirSync(join(p, 'Default', 'Sessions'), { recursive: true });
      writeFileSync(join(p, 'Default', 'Sessions', 'Session_1'), `${PII[0]} ${PII[1]}`);
      const ctx = new FakeContext(p);
      contexts.push(ctx);
      return Promise.resolve(ctx as unknown as BrowserContext);
    },
  });
  return { host, contexts };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const cleared = (ctx: FakeContext) => ctx.cdp.filter((c) => c.method === 'Storage.clearDataForOrigin').map((c) => (c.params as { origin: string; storageTypes: string }).origin);

describe('Rozgar browser host session cleanup (B4-04)', () => {
  it('a host created over a profile left by a crash scrubs it at once', () => {
    writeUsedProfile();
    createBrowserHost({ userData: dir, launch: () => Promise.reject(new Error('not used')) });
    expect(leaks()).toEqual([]);
    expect(readdirSync(join(profile, 'Default')).sort()).toEqual([...KEPT_PROFILE_FILES].sort());
  });

  it('close(): clears every visited site, all cookies and the cache through CDP, closes, then deletes the session files', async () => {
    const { host, contexts } = hostWithFake();
    const page = await host.openPage('https://job-boards.greenhouse.io/acme/jobs/1');
    (page as unknown as FakePage).subframe('https://www.recaptcha.example/anchor');
    const ctx = contexts[0]!;
    expect(existsSync(join(profile, 'Default', 'Sessions'))).toBe(true);
    await host.close();
    expect(cleared(ctx).sort()).toEqual(['https://job-boards.greenhouse.io', 'https://www.recaptcha.example']);
    for (const c of ctx.cdp.filter((x) => x.method === 'Storage.clearDataForOrigin')) expect(c.params).toMatchObject({ storageTypes: 'all' });
    expect(ctx.cdp.map((c) => c.method)).toEqual(expect.arrayContaining(['Network.clearBrowserCookies', 'Network.clearBrowserCache']));
    // CDP first, while the browser runs; the files are deleted only after it closed.
    expect(ctx.closedAt).toBe(ctx.cdp.length);
    expect(ctx.sessionsAtClose).toBe(true);
    expect(existsSync(join(profile, 'Default', 'Sessions'))).toBe(false);
    expect(leaks()).toEqual([]);
    expect(host.channel()).toBeNull();
  });

  it('closing a tab clears only its sites no other open tab uses; closing the last tab closes the browser and scrubs', async () => {
    const { host, contexts } = hostWithFake();
    const a = (await host.openPage('https://jobs.lever.co/acme/1')) as unknown as FakePage;
    const ctx = contexts[0]!;
    const b = await ctx.newPage();
    await b.goto('https://jobs.ashbyhq.com/acme/2');
    const c = await ctx.newPage();
    await c.goto('https://jobs.lever.co/acme/3');

    a.userClose();
    await flush();
    // jobs.lever.co is still open in tab c: not cleared.
    expect(cleared(ctx)).toEqual([]);
    b.userClose();
    await flush();
    expect(cleared(ctx)).toEqual(['https://jobs.ashbyhq.com']);
    expect(ctx.closedAt).toBeNull();

    c.userClose();
    await flush();
    await flush();
    expect(ctx.closedAt).not.toBeNull();
    expect(host.channel()).toBeNull();
    expect(existsSync(join(profile, 'Default', 'Sessions'))).toBe(false);
    expect(leaks()).toEqual([]);
  });

  it('the user quitting the browser: the profile is scrubbed after it exits; the next fill starts clean', async () => {
    const { host, contexts } = hostWithFake();
    await host.openPage('https://job-boards.greenhouse.io/acme/jobs/1');
    contexts[0]!.userQuit();
    expect(host.channel()).toBeNull();
    expect(leaks()).toEqual([]);
    // A new session relaunches (scrubbing again before launch) and works.
    await host.openPage('https://job-boards.greenhouse.io/acme/jobs/2');
    expect(contexts).toHaveLength(2);
    expect(host.channel()).toBe('chrome');
    await host.close();
    expect(leaks()).toEqual([]);
  });

  it('a browser without CDP (or a CDP call that fails) still closes and scrubs', async () => {
    const host = createBrowserHost({
      userData: dir,
      channels: ['chrome'],
      launch: (p) => {
        mkdirSync(join(p, 'Default', 'Sessions'), { recursive: true });
        writeFileSync(join(p, 'Default', 'Sessions', 'Session_1'), PII[0]!);
        const ctx = new FakeContext(p);
        (ctx as unknown as { newCDPSession: () => Promise<never> }).newCDPSession = () => Promise.reject(new Error('Target closed'));
        return Promise.resolve(ctx as unknown as BrowserContext);
      },
    });
    await host.openPage('https://job-boards.greenhouse.io/acme/jobs/1');
    await host.close();
    expect(leaks()).toEqual([]);
  });
});
