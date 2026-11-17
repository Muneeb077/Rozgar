/**
 * MIME builder for Gmail drafts (M2-4): header injection through `to` / `subject` is refused,
 * attachments are base64 PDFs with safe names, and the draft reaches `users.drafts.create` only.
 */
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MAX_ATTACHMENT_BYTES,
  base64Lines,
  buildMimeMessage,
  encodeHeaderValue,
  toGmailRaw,
  validateAddress,
} from '../../../src/main/gmail/mime';
import { createGmailService } from '../../../src/main/gmail/service';
import { createGmailTokenStore } from '../../../src/main/gmail/token-store';
import { FAKE_CLIENT, createFakeGoogle } from '../../helpers/fake-google';
import { expectWithinBudget } from '../../helpers/perf';
import { fakeKeyWrapper, tempDir } from '../../helpers/security-core';

const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 256))]);
const BOUNDARY = '=_rozgar_000000000000000000000000000000000000';

/** Splits header block / body and parses header names (unfolded). */
function headersOf(mime: string): string[] {
  const head = mime.split('\r\n\r\n')[0]!;
  return head.replace(/\r\n[ \t]/g, ' ').split('\r\n');
}

describe('MIME builder', () => {
  it('builds a single-part text message with CRLF and base64 body', () => {
    const mime = buildMimeMessage({ to: 'hr@acme.example', subject: 'Application: Developer', body: 'Hello\nWorld' });
    expect(headersOf(mime)).toEqual([
      'To: hr@acme.example',
      'Subject: Application: Developer',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
    ]);
    const body = mime.split('\r\n\r\n')[1]!.trim();
    expect(Buffer.from(body, 'base64').toString('utf8')).toBe('Hello\r\nWorld');
    expect(mime).not.toMatch(/[^\r]\n/);
  });

  it('multipart with the PDF attachment, base64 at 76 columns, exact bytes round-trip', () => {
    const mime = buildMimeMessage(
      { to: 'hr@acme.example', subject: 'Hi', body: 'Body', attachment: { filename: 'Jane Doe - Resume (Acme).pdf', data: PDF } },
      BOUNDARY,
    );
    expect(mime).toContain(`Content-Type: multipart/mixed; boundary="${BOUNDARY}"`);
    expect(mime).toContain('Content-Type: application/pdf; name="Jane Doe - Resume (Acme).pdf"');
    expect(mime).toContain('Content-Disposition: attachment; filename="Jane Doe - Resume (Acme).pdf"');
    expect(mime.endsWith(`--${BOUNDARY}--\r\n`)).toBe(true);
    const parts = mime.split(`--${BOUNDARY}`);
    expect(parts).toHaveLength(4);
    const pdfB64 = parts[2]!.split('\r\n\r\n')[1]!.trim();
    for (const line of pdfB64.split('\r\n')) expect(line.length).toBeLessThanOrEqual(76);
    expect(Buffer.from(pdfB64.replace(/\r\n/g, ''), 'base64').equals(PDF)).toBe(true);
  });

  it('encodes non-ASCII subjects as RFC 2047 words of ≤ 75 chars', () => {
    const subject = 'Candidature : Développeuse logicielle à Montréal — équipe données 🚀 '.repeat(2).trim();
    const enc = encodeHeaderValue(subject);
    const words = enc.split('\r\n ');
    for (const w of words) {
      expect(w).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
      expect(w.length).toBeLessThanOrEqual(75);
    }
    const decoded = words.map((w) => Buffer.from(w.slice(10, -2), 'base64').toString('utf8')).join('');
    expect(decoded).toBe(subject);
    // A literal "=?" in ASCII is encoded too, so it cannot be read as an encoded-word.
    expect(encodeHeaderValue('a =?x?= b')).toMatch(/^=\?UTF-8\?B\?/);
  });

  it.each([
    'Hi\r\nBcc: victim@example.com',
    'Hi\nBcc: victim@example.com',
    'Hi\rBcc: x@y.z',
    'Hi\u0000',
    'Tab\there',
    'Hi Bcc: x@y.z',
    'Hi\u0085next',
    '   ',
    '',
    'x'.repeat(251),
  ])('rejects subject %j', (subject) => {
    expect(() => buildMimeMessage({ to: 'hr@acme.example', subject, body: 'b' })).toThrow(/subject/i);
  });

  it.each([
    'hr@acme.example\r\nBcc: victim@example.com',
    'hr@acme.example\nCc: x@y.z',
    'hr@acme.example, other@evil.example',
    'hr@acme.example;other@evil.example',
    'Jane <hr@acme.example>',
    '"hr"@acme.example',
    'hr @acme.example',
    'hr@acme',
    'hr@-acme.example',
    'hr@acme..example',
    '.hr@acme.example',
    'hr.@acme.example',
    'hr@acme.example (comment)',
    '@acme.example',
    'hr@',
    `${'a'.repeat(65)}@acme.example`,
    `hr@${'a'.repeat(250)}.example`,
    'hr@acme.example\u0000',
    'hré@acme.example',
    '',
  ])('rejects recipient %j', (to) => {
    expect(() => buildMimeMessage({ to, subject: 'Hi', body: 'b' })).toThrow(/recipient/i);
  });

  it.each(['jobs@acme.example', 'first.last+tag@sub.acme.co', "o'brien@acme.ca", 'a_b-c@x-y.io'])('accepts recipient %s', (to) => {
    expect(validateAddress(to)).toBe(to);
  });

  it('the body cannot inject headers or boundaries (it is base64)', () => {
    const evil = `x\r\n\r\n--${BOUNDARY}\r\nContent-Type: text/html\r\n\r\n<script>`;
    const mime = buildMimeMessage({ to: 'a@b.co', subject: 's', body: evil, attachment: { filename: 'r.pdf', data: PDF } }, BOUNDARY);
    expect(mime.split(`--${BOUNDARY}`)).toHaveLength(4);
    expect(mime).not.toContain('<script>');
    expect(mime).not.toContain('text/html');
  });

  it.each([
    ['../../etc/passwd.pdf', PDF],
    ['resume.pdf"; x="y.pdf', PDF],
    ['resume\r\nX: y.pdf', PDF],
    ['résumé.pdf', PDF],
    ['resume.exe', PDF],
    ['resume.pdf.exe', PDF],
    ['.pdf', PDF],
    ['dir/resume.pdf', PDF],
    ['dir\\resume.pdf', PDF],
    [`${'a'.repeat(97)}.pdf`, PDF],
    ['resume.pdf', Buffer.from('MZ not a pdf')],
    ['resume.pdf', Buffer.alloc(0)],
    ['resume.pdf', Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(MAX_ATTACHMENT_BYTES)])],
  ])('rejects attachment %j', (filename, data) => {
    expect(() => buildMimeMessage({ to: 'a@b.co', subject: 's', body: 'b', attachment: { filename, data } })).toThrow();
  });

  it('rejects an odd boundary', () => {
    expect(() => buildMimeMessage({ to: 'a@b.co', subject: 's', body: 'b', attachment: { filename: 'r.pdf', data: PDF } }, 'a"b\r\n')).toThrow();
  });

  it('a 2 MB PDF builds quickly and fits the 5 MB request cap after base64url', () => {
    const big = Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(MAX_ATTACHMENT_BYTES - 5, 1)]);
    let raw = '';
    expectWithinBudget(() => {
      raw = toGmailRaw(buildMimeMessage({ to: 'a@b.co', subject: 's', body: 'b'.repeat(10_000), attachment: { filename: 'r.pdf', data: big } }));
    }, 500, 'mime 2 MB');
    expect(JSON.stringify({ message: { raw } }).length).toBeLessThan(5 * 1024 * 1024);
    expect(raw).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('base64Lines wraps at 76', () => {
    expect(base64Lines(Buffer.alloc(57 * 2, 1)).split('\r\n').map((l) => l.length)).toEqual([76, 76]);
  });
});

describe('createDraft', () => {
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    while (cleanups.length) cleanups.pop()!();
  });

  async function connected() {
    const g = createFakeGoogle();
    const tmp = tempDir('rozgar-gmail-draft-');
    cleanups.push(() => tmp.cleanup());
    const gmail = createGmailService({
      http: g.http,
      store: createGmailTokenStore(join(tmp.dir, 'gmail.enc.json'), fakeKeyWrapper()),
      clientCredentials: () => Promise.resolve(FAKE_CLIENT),
      openExternal: (url) => {
        void g.browser(url).catch(() => undefined);
        return Promise.resolve();
      },
    });
    await gmail.connect();
    return { g, gmail };
  }

  it('posts to users.drafts.create only, with the base64url MIME', async () => {
    const { g, gmail } = await connected();
    const r = await gmail.createDraft({ to: 'jobs@acme.example', subject: 'Application — Developer', body: 'Dear team', attachment: { filename: 'resume.pdf', data: PDF } });
    expect(r).toEqual({ draftId: 'r-draft-1', messageId: 'msg-1' });
    expect(g.drafts).toHaveLength(1);
    expect(g.drafts[0]!.mime).toContain('To: jobs@acme.example');
    expect(g.drafts[0]!.mime).toContain('Content-Disposition: attachment; filename="resume.pdf"');
    const gmailCalls = g.requests.filter((q) => q.url.hostname === 'gmail.googleapis.com').map((q) => `${q.method} ${q.url.pathname}`);
    expect(gmailCalls).toEqual(['GET /gmail/v1/users/me/profile', 'POST /gmail/v1/users/me/drafts']);
    expect(g.unknownRequests).toEqual([]);
  });

  it('invalid input fails before any network request', async () => {
    const { g, gmail } = await connected();
    const before = g.requests.length;
    await expect(gmail.createDraft({ to: 'a@b.co\r\nBcc: x@y.z', subject: 's', body: 'b' })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(g.requests.length).toBe(before);
  });

  it('not connected → not_connected', async () => {
    const g = createFakeGoogle();
    const tmp = tempDir('rozgar-gmail-draft-');
    cleanups.push(() => tmp.cleanup());
    const gmail = createGmailService({
      http: g.http,
      store: createGmailTokenStore(join(tmp.dir, 'gmail.enc.json'), fakeKeyWrapper()),
      clientCredentials: () => Promise.resolve(FAKE_CLIENT),
      openExternal: () => Promise.resolve(),
    });
    await expect(gmail.createDraft({ to: 'a@b.co', subject: 's', body: 'b' })).rejects.toMatchObject({ code: 'not_connected' });
  });
});
