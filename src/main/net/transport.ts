/**
 * The socket-level part of the HTTP clients, behind a small interface so tests can inject a fake.
 *
 * The real transports connect to the **already checked** IP address (`address`) through a fixed
 * `lookup`, while TLS still verifies the certificate against the host name (SNI + hostname check).
 * That closes the DNS-rebinding window between "resolve and check" and "connect".
 */
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import type { LookupFunction } from 'node:net';
import { pipeline, type Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { HttpClientError } from './errors';

export interface TransportRequest {
  url: URL;
  /** The vetted IP address to connect to. */
  address: string;
  family: 4 | 6;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: Buffer;
  signal: AbortSignal;
}

export interface TransportResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Readable;
}

export type Transport = (req: TransportRequest) => Promise<TransportResponse>;

export interface NodeTransportOptions {
  /** Extra CA certificates (tests only; production uses the system/Node trust store). */
  ca?: string | Buffer | (string | Buffer)[];
}

function fixedLookup(address: string, family: 4 | 6): LookupFunction {
  return ((_hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
    if (options?.all) callback(null, [{ address, family }]);
    else callback(null, address, family);
  }) as unknown as LookupFunction;
}

function send(
  req: TransportRequest,
  make: typeof httpsRequest | typeof httpRequest,
  tls: NodeTransportOptions,
): Promise<TransportResponse> {
  const options: RequestOptions & { autoSelectFamily?: boolean } = {
    protocol: req.url.protocol,
    hostname: req.url.hostname,
    path: `${req.url.pathname}${req.url.search}`,
    method: req.method,
    headers: req.headers,
    lookup: fixedLookup(req.address, req.family),
    // Never fall back to other addresses; never reuse a socket across checks.
    autoSelectFamily: false,
    agent: false,
    signal: req.signal,
    ...(req.url.port ? { port: Number(req.url.port) } : {}),
    ...(req.url.protocol === 'https:' ? { servername: req.url.hostname, rejectUnauthorized: true } : {}),
    ...(tls.ca ? { ca: tls.ca } : {}),
  };
  return new Promise((resolve, reject) => {
    const r = make(options, (res: IncomingMessage) => {
      resolve({ status: res.statusCode ?? 0, headers: res.headers, body: res });
    });
    r.on('error', reject);
    if (req.body) r.end(req.body);
    else r.end();
  });
}

export function createNodeTransport(options: NodeTransportOptions = {}): Transport {
  return (req) => send(req, req.url.protocol === 'https:' ? httpsRequest : httpRequest, options);
}

/**
 * Reads a body with a cap on the **decoded** size (zip-bomb safe). gzip, deflate and br are decoded;
 * anything else is returned raw.
 */
export async function readBody(
  res: TransportResponse,
  maxBytes: number,
  host: string,
): Promise<{ data: Buffer; decoded: boolean }> {
  const encoding = String(res.headers['content-encoding'] ?? '')
    .trim()
    .toLowerCase();
  const decoder =
    encoding === 'gzip' || encoding === 'x-gzip'
      ? createGunzip()
      : encoding === 'deflate'
        ? createInflate()
        : encoding === 'br'
          ? createBrotliDecompress()
          : null;
  let stream: Readable = res.body;
  if (decoder) {
    pipeline(res.body, decoder, () => undefined);
    stream = decoder;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of stream as AsyncIterable<Uint8Array>) {
      total += chunk.byteLength;
      if (total > maxBytes) {
        throw new HttpClientError('TOO_LARGE', `Response from ${host} exceeds ${maxBytes} bytes`, host);
      }
      chunks.push(Buffer.from(chunk));
    }
  } catch (err) {
    res.body.destroy();
    decoder?.destroy();
    throw err;
  }
  return { data: Buffer.concat(chunks), decoded: decoder !== null };
}

/** Discards a body we will not read (redirect hops). */
export function discardBody(res: TransportResponse): void {
  res.body.on('error', () => undefined);
  res.body.destroy();
}

/** Lower-cased header names; multi-valued headers joined with `, `. */
export function normalizeHeaders(raw: TransportResponse['headers'], dropEncoding: boolean): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    const key = name.toLowerCase();
    if (dropEncoding && (key === 'content-encoding' || key === 'content-length')) continue;
    out[key] = Array.isArray(value) ? value.join(', ') : String(value);
  }
  return out;
}
