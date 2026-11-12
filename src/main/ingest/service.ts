/**
 * Ingestion service + IPC handlers (`ingest.github`, `ingest.portfolio`, `ingest.textFile`). Fetch ->
 * candidates -> merge into the content pool -> `ImportResult`. Storage, the HTTP client, the GitHub
 * token and the native file dialog are injected; wiring into the app happens in M3.
 */
import { constants } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import type { ContentItem, ImportResult } from '../../shared/contracts/content';
import type { HttpClient } from '../../shared/contracts/job';
import { IpcHandlerError, type IpcHandlers } from '../ipc/router';
import type { Logger } from '../log/logger';
import { IngestError, isIngestError } from './errors';
import { fetchGithubCandidates, type GithubIngestOptions } from './github';
import { mergeCandidates, type IngestCandidates, type MergeOptions } from './merge';
import { fetchPortfolioCandidates, type PortfolioIngestOptions } from './portfolio';
import { MAX_TEXT_FILE_BYTES, parseTextFileCandidates, TEXT_FILE_EXTENSIONS } from './textfile';

/** Content pool access (M3 backs it with the `content_item` table). */
export interface ContentStore {
  list(): readonly ContentItem[] | Promise<readonly ContentItem[]>;
  /** Insert or replace by id, in the given order (parents before children), ideally in one transaction. */
  upsert(items: readonly ContentItem[]): void | Promise<void>;
}

/** The parts of `RozgarHttpClient` ingestion needs. */
export interface IngestHttpClient extends HttpClient {
  withAllowedHosts(hosts: Iterable<string>): HttpClient;
}

export interface IngestServiceDeps {
  http: IngestHttpClient;
  content: ContentStore;
  /** Optional fine-grained GitHub token (e.g. `core.secrets.getForUse('github')`). */
  githubToken?: () => Promise<string | null> | string | null;
  log?: Logger;
  github?: Omit<GithubIngestOptions, 'user' | 'token' | 'signal' | 'log'>;
  portfolio?: Omit<PortfolioIngestOptions, 'url' | 'signal' | 'log'>;
  merge?: MergeOptions;
}

export interface IngestService {
  github(user: string, signal?: AbortSignal): Promise<ImportResult>;
  portfolio(url: string, signal?: AbortSignal): Promise<ImportResult>;
  textFile(fileName: string, content: string | Uint8Array): Promise<ImportResult>;
}

export function createIngestService(deps: IngestServiceDeps): IngestService {
  const log = deps.log?.child('ingest');
  const running = new Set<string>();

  async function run(kind: string, produce: () => Promise<IngestCandidates>): Promise<ImportResult> {
    if (running.has(kind)) throw new IngestError('invalid_input', 'This import is already running');
    running.add(kind);
    try {
      const candidates = await produce();
      const existing = await deps.content.list();
      const { upserts, result } = mergeCandidates(existing, candidates, deps.merge);
      if (upserts.length > 0) await deps.content.upsert(upserts);
      log?.info('import finished', {
        source: kind,
        added: result.added,
        updated: result.updated,
        skipped: result.skipped,
        warnings: result.warnings.length,
      });
      return result;
    } catch (err) {
      log?.warn('import failed', { source: kind, code: isIngestError(err) ? err.code : 'internal' });
      throw err;
    } finally {
      running.delete(kind);
    }
  }

  return {
    github: (user, signal) =>
      run('github', async () => {
        const token = deps.githubToken ? await deps.githubToken() : null;
        return fetchGithubCandidates(deps.http, {
          ...deps.github,
          user,
          token,
          ...(signal ? { signal } : {}),
          ...(log ? { log } : {}),
        });
      }),
    portfolio: (url, signal) =>
      run('portfolio', async () => {
        let host: string;
        let http: HttpClient;
        try {
          host = new URL(url).hostname;
          http = deps.http.withAllowedHosts([host]);
        } catch {
          throw new IngestError('invalid_input', 'The portfolio URL must be a public https:// address');
        }
        return fetchPortfolioCandidates(http, {
          ...deps.portfolio,
          url,
          ...(signal ? { signal } : {}),
          ...(log ? { log } : {}),
        });
      }),
    textFile: (fileName, content) => run('textfile', () => Promise.resolve(parseTextFileCandidates({ content, fileName }))),
  };
}

/**
 * Reads a user-chosen text file for `ingest.textFile`: regular file only (checked before opening, so a
 * FIFO can't block, and again on the open handle), allowed extension, size checked on the open handle
 * before reading (no TOCTOU between stat and read), never more than `maxBytes` read.
 */
export async function readTextFileCapped(
  filePath: string,
  maxBytes = MAX_TEXT_FILE_BYTES,
): Promise<{ fileName: string; bytes: Uint8Array }> {
  const ext = extname(filePath).slice(1).toLowerCase();
  if (!(TEXT_FILE_EXTENSIONS as readonly string[]).includes(ext)) {
    throw new IngestError('unsupported', 'Only .txt and .md files can be imported');
  }
  // Refuse FIFOs, sockets, devices and directories before opening: `open` on a FIFO blocks until a
  // writer appears (B1-A06). O_NONBLOCK covers a swap between this check and the open; the handle is
  // checked again below.
  let pre;
  try {
    pre = await stat(filePath);
  } catch {
    throw new IngestError('not_found', 'The file could not be opened');
  }
  if (!pre.isFile()) throw new IngestError('unsupported', 'Only regular files can be imported');
  let handle;
  try {
    handle = await open(filePath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch {
    throw new IngestError('not_found', 'The file could not be opened');
  }
  try {
    const st = await handle.stat();
    if (!st.isFile()) throw new IngestError('unsupported', 'Only regular files can be imported');
    if (st.size > maxBytes) throw new IngestError('too_large', 'The file is too large to import (max 1 MB)');
    const buf = Buffer.alloc(maxBytes + 1);
    let total = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buf, total, buf.length - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) throw new IngestError('too_large', 'The file is too large to import (max 1 MB)');
    }
    return { fileName: basename(filePath), bytes: new Uint8Array(buf.subarray(0, total)) };
  } finally {
    await handle.close();
  }
}

export interface IngestHandlerDeps {
  service: IngestService;
  /** Shows the native open dialog (`.txt` / `.md`) and returns the chosen path, or null if cancelled. */
  chooseTextFile: () => Promise<string | null>;
  /** Defaults to `readTextFileCapped`. */
  readTextFile?: (filePath: string) => Promise<{ fileName: string; bytes: Uint8Array }>;
}

function toHandlerError(err: unknown): never {
  if (isIngestError(err)) throw new IpcHandlerError(err.message);
  throw err;
}

/** Registers the three `ingest.*` channels into the router's handler map. */
export function registerIngestHandlers(handlers: IpcHandlers, deps: IngestHandlerDeps): void {
  const read = deps.readTextFile ?? ((p: string) => readTextFileCapped(p));
  handlers['ingest.github'] = ({ user }) => deps.service.github(user).catch(toHandlerError);
  handlers['ingest.portfolio'] = ({ url }) => deps.service.portfolio(url).catch(toHandlerError);
  handlers['ingest.textFile'] = async () => {
    try {
      const path = await deps.chooseTextFile();
      if (path === null) return null;
      const file = await read(path);
      return await deps.service.textFile(file.fileName, file.bytes);
    } catch (err) {
      return toHandlerError(err);
    }
  };
}
