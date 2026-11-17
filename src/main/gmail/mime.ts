/**
 * RFC 5322 / 2045 message for a Gmail draft. Built from validated parts only:
 *
 * - `to`: exactly one plain address (`local@domain`); no display name, list, comment, angle
 *   brackets, whitespace or line break, so nothing can add a header or a second recipient.
 * - `subject`: no control characters at all (CR/LF/NUL/tab...); non-ASCII goes out as RFC 2047
 *   encoded-words (`=?UTF-8?B?...?=`), each under the 75-character limit, folded.
 * - body and attachment are base64 (76-character lines), so their content can never form a header
 *   or a MIME boundary line; the boundary is random and checked anyway.
 * - attachment: a PDF (`%PDF-` magic), a plain filename ending in `.pdf`, at most
 *   {@link MAX_ATTACHMENT_BYTES}.
 */
import { randomBytes } from 'node:crypto';
import { GmailError } from './errors';

export const MAX_SUBJECT_LENGTH = 250;
export const MAX_BODY_LENGTH = 100_000;
/** Keeps the base64url'd draft under the HttpClient's 5 MB request cap. */
export const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;
export const MAX_FILENAME_LENGTH = 100;

export interface DraftAttachment {
  filename: string;
  data: Buffer;
}

export interface DraftInput {
  to: string;
  subject: string;
  body: string;
  attachment?: DraftAttachment;
}

const ADDRESS = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const FILENAME = /^[A-Za-z0-9][A-Za-z0-9 ._()-]*\.pdf$/i;

const invalid = (message: string) => new GmailError('invalid_input', message);

export function validateAddress(to: string): string {
  if (typeof to !== 'string' || to.length > 254 || !ADDRESS.test(to)) throw invalid('The recipient must be one plain email address.');
  const [local] = to.split('@');
  if (local!.length > 64) throw invalid('The recipient must be one plain email address.');
  return to;
}

export function validateSubject(subject: string): string {
  if (typeof subject !== 'string' || subject.trim().length === 0) throw invalid('The subject is empty.');
  if (CONTROL.test(subject)) throw invalid('The subject must be a single line.');
  if (subject.length > MAX_SUBJECT_LENGTH) throw invalid(`The subject is longer than ${MAX_SUBJECT_LENGTH} characters.`);
  return subject;
}

export function validateAttachment(a: DraftAttachment): DraftAttachment {
  if (typeof a.filename !== 'string' || a.filename.length > MAX_FILENAME_LENGTH || !FILENAME.test(a.filename) || a.filename.includes('..')) {
    throw invalid('The attachment needs a plain file name ending in .pdf.');
  }
  if (!Buffer.isBuffer(a.data) || a.data.byteLength === 0) throw invalid('The attachment is empty.');
  if (a.data.byteLength > MAX_ATTACHMENT_BYTES) throw invalid('The PDF is too large to attach (2 MB max).');
  if (a.data.subarray(0, 5).toString('latin1') !== '%PDF-') throw invalid('The attachment is not a PDF.');
  return a;
}

/** base64 wrapped at 76 characters with CRLF (RFC 2045 §6.8). */
export function base64Lines(data: Buffer): string {
  const b64 = data.toString('base64');
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 76) lines.push(b64.slice(i, i + 76));
  return lines.join('\r\n');
}

/** RFC 2047 B-encoding, split on code points so no encoded-word exceeds 75 characters. */
export function encodeHeaderValue(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value) && !value.includes('=?')) return value;
  const words: string[] = [];
  let chunk = '';
  // 45 bytes of UTF-8 → 60 base64 chars + 12 for the =?UTF-8?B?...?= wrapper = 72.
  for (const ch of value) {
    if (Buffer.byteLength(chunk + ch, 'utf8') > 45) {
      words.push(chunk);
      chunk = '';
    }
    chunk += ch;
  }
  if (chunk) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`).join('\r\n ');
}

function normalizeBody(body: string): string {
  if (typeof body !== 'string') throw invalid('The message body is missing.');
  if (body.length > MAX_BODY_LENGTH) throw invalid('The message body is too long.');
  return body.replace(/\r\n?|\n/g, '\r\n');
}

/** Builds the RFC 5322 message (CRLF line endings). `boundary` is injectable for tests. */
export function buildMimeMessage(input: DraftInput, boundary = `=_rozgar_${randomBytes(18).toString('hex')}`): string {
  const to = validateAddress(input.to);
  const subject = validateSubject(input.subject);
  const body = base64Lines(Buffer.from(normalizeBody(input.body), 'utf8'));
  const headers = [`To: ${to}`, `Subject: ${encodeHeaderValue(subject)}`, 'MIME-Version: 1.0'];
  const textPart = ['Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: base64', '', body];
  if (!input.attachment) return [...headers, ...textPart].join('\r\n') + '\r\n';

  const attachment = validateAttachment(input.attachment);
  const encoded = base64Lines(attachment.data);
  if (!/^[A-Za-z0-9'()+_,./:=?-]{1,70}$/.test(boundary)) throw invalid('Invalid boundary.');
  if (body.includes(boundary) || encoded.includes(boundary)) throw invalid('Invalid boundary.');
  const name = attachment.filename;
  return (
    [
      ...headers,
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      ...textPart,
      `--${boundary}`,
      `Content-Type: application/pdf; name="${name}"`,
      `Content-Disposition: attachment; filename="${name}"`,
      'Content-Transfer-Encoding: base64',
      '',
      encoded,
      `--${boundary}--`,
    ].join('\r\n') + '\r\n'
  );
}

/** The `raw` field of `users.drafts.create`: base64url of the whole message. */
export function toGmailRaw(message: string): string {
  return Buffer.from(message, 'utf8').toString('base64url');
}
