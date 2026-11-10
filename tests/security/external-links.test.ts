/**
 * `app.openExternal` (B0-B01): https only, rate-limited, confirm dialog for non-allowlisted hosts.
 * Fixer 2, M0.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  EXTERNAL_LINK_ALLOWLIST,
  createExternalLinkOpener,
  createRateLimiter,
  isAllowlistedHost,
} from '../../src/main/external-links';
import { IpcHandlerError } from '../../src/main/ipc/router';

function setup(confirmAnswer = true, clock = { t: 0 }) {
  const openExternal = vi.fn(() => Promise.resolve());
  const confirm = vi.fn((_host: string, _url: string) => Promise.resolve(confirmAnswer));
  const open = createExternalLinkOpener({ openExternal, confirm, now: () => clock.t });
  return { open, openExternal, confirm, clock };
}

describe('isAllowlistedHost', () => {
  it.each([
    'greenhouse.io',
    'boards.greenhouse.io',
    'jobs.lever.co',
    'jobs.ashbyhq.com',
    'www.adzuna.ca',
    'www.adzuna.com',
    'jooble.org',
    'www.jobbank.gc.ca',
    'www.linkedin.com',
    'ca.indeed.com',
    'acme.wd5.myworkdayjobs.com',
    'github.com',
    'GITHUB.COM',
  ])('allows %s', (host) => {
    expect(isAllowlistedHost(host, EXTERNAL_LINK_ALLOWLIST)).toBe(true);
  });

  it.each([
    'evilgreenhouse.io',
    'greenhouse.io.evil.example',
    'github.com.evil.example',
    'notlinkedin.com',
    'linkedin.co',
    'indeed.com.',
    'example.com',
    '',
  ])('does not allow %s', (host) => {
    expect(isAllowlistedHost(host, EXTERNAL_LINK_ALLOWLIST)).toBe(false);
  });

  it('the allowlist is frozen', () => {
    expect(Object.isFrozen(EXTERNAL_LINK_ALLOWLIST)).toBe(true);
  });
});

describe('createRateLimiter', () => {
  it('allows max per sliding window', () => {
    let t = 0;
    const l = createRateLimiter(3, 60_000, () => t);
    expect([l.tryAcquire(), l.tryAcquire(), l.tryAcquire(), l.tryAcquire()]).toEqual([true, true, true, false]);
    t = 59_999;
    expect(l.tryAcquire()).toBe(false);
    t = 60_000;
    expect([l.tryAcquire(), l.tryAcquire(), l.tryAcquire(), l.tryAcquire()]).toEqual([true, true, true, false]);
  });
});

describe('createExternalLinkOpener', () => {
  it('opens allowlisted https links without a dialog', async () => {
    const { open, openExternal, confirm } = setup();
    expect(await open('https://boards.greenhouse.io/acme/jobs/1')).toEqual({ opened: true });
    expect(confirm).not.toHaveBeenCalled();
    expect(openExternal).toHaveBeenCalledWith('https://boards.greenhouse.io/acme/jobs/1');
  });

  it('asks before opening other hosts and passes the host to the dialog', async () => {
    const { open, openExternal, confirm } = setup(true);
    expect(await open('https://attacker.example/c?d=1')).toEqual({ opened: true });
    expect(confirm).toHaveBeenCalledWith('attacker.example', 'https://attacker.example/c?d=1', undefined);
    expect(openExternal).toHaveBeenCalledOnce();
  });

  it('does not open when the user cancels', async () => {
    const { open, openExternal } = setup(false);
    expect(await open('https://attacker.example/')).toEqual({ opened: false });
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('shows IDN hosts in punycode', async () => {
    const { open, confirm } = setup(false);
    await open('https://аpple.com/');
    expect(confirm.mock.calls[0]?.[0]).toMatch(/^xn--/);
  });

  it.each([
    'http://greenhouse.io/x',
    'https://user:pw@greenhouse.io/x',
    'https://user@greenhouse.io/x',
    'javascript:alert(1)',
    'file:///etc/passwd',
    'not a url',
  ])('refuses %j with FAILED', async (url) => {
    const { open, openExternal, confirm } = setup();
    await expect(open(url)).rejects.toBeInstanceOf(IpcHandlerError);
    expect(openExternal).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('rate-limits to 3 requests per minute, before any dialog', async () => {
    const { open, openExternal, confirm, clock } = setup(true);
    await open('https://github.com/a');
    await open('https://example.com/b');
    await open('https://github.com/c');
    await expect(open('https://github.com/d')).rejects.toThrow(/Too many links/);
    await expect(open('https://example.com/e')).rejects.toThrow(/Too many links/);
    expect(openExternal).toHaveBeenCalledTimes(3);
    expect(confirm).toHaveBeenCalledTimes(1);
    clock.t = 60_000;
    expect(await open('https://github.com/f')).toEqual({ opened: true });
  });

  it('only one confirm dialog at a time', async () => {
    let resolve!: (v: boolean) => void;
    const confirm = vi.fn(() => new Promise<boolean>((r) => (resolve = r)));
    const open = createExternalLinkOpener({ openExternal: () => Promise.resolve(), confirm });
    const first = open('https://a.example/');
    await expect(open('https://b.example/')).rejects.toThrow(/waiting for confirmation/);
    resolve(false);
    expect(await first).toEqual({ opened: false });
    expect(confirm).toHaveBeenCalledOnce();
  });

  it('extra allowed hosts (e.g. the portfolio host) skip the dialog', async () => {
    const confirm = vi.fn(() => Promise.resolve(false));
    const open = createExternalLinkOpener({
      openExternal: () => Promise.resolve(),
      confirm,
      extraAllowedHosts: () => ['me.dev'],
    });
    expect(await open('https://me.dev/projects')).toEqual({ opened: true });
    expect(confirm).not.toHaveBeenCalled();
  });

  // RetestB note 2: main passes the requesting WebContents so the dialog can be modal to that window.
  it('hands the sender through to the confirm dialog', async () => {
    const sender = { id: 7 };
    const confirm = vi.fn((_h: string, _u: string, _s: { id: number } | undefined) => Promise.resolve(false));
    const open = createExternalLinkOpener<{ id: number }>({ openExternal: () => Promise.resolve(), confirm });
    await open('https://blog.example.org/post', sender);
    expect(confirm).toHaveBeenCalledWith('blog.example.org', 'https://blog.example.org/post', sender);
  });
});

// B0-RB01: job and ATS links are never local, so non-public hosts are refused before any dialog.
describe('openExternal refuses non-public hosts (B0-RB01)', () => {
  it.each([
    'https://127.0.0.1/',
    'https://127.0.0.1:631/admin/',
    'https://localhost/',
    'https://192.168.1.1/cgi-bin/reboot',
    'https://10.0.0.1/',
    'https://169.254.169.254/latest/meta-data/',
    'https://printer.local/',
    'https://[::1]/',
  ])('refuses %s with FAILED, no dialog, nothing opened', async (url) => {
    const { open, openExternal, confirm } = setup(true);
    const err = await open(url).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IpcHandlerError);
    expect((err as Error).message).toMatch(/local or private network/);
    expect(confirm).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('extra allowed hosts cannot whitelist a local host', async () => {
    const confirm = vi.fn(() => Promise.resolve(true));
    const openExternal = vi.fn(() => Promise.resolve());
    const open = createExternalLinkOpener({ openExternal, confirm, extraAllowedHosts: () => ['printer.local'] });
    await expect(open('https://printer.local/')).rejects.toBeInstanceOf(IpcHandlerError);
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('public hosts still go through the normal flow', async () => {
    const { open, openExternal } = setup(true);
    expect(await open('https://8.8.8.8/')).toEqual({ opened: true });
    expect(await open('https://boards.greenhouse.io/acme')).toEqual({ opened: true });
    expect(openExternal).toHaveBeenCalledTimes(2);
  });
});
