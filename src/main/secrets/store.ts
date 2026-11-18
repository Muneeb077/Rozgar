/**
 * Secrets store (SECURITY §4.2): API keys and tokens, each value wrapped with the OS keychain
 * (`safeStorage`) and kept in `secrets.enc.json` (0600). Values are decrypted only in `getForUse`, at
 * the moment of use, inside main.
 *
 * Write-only from the UI: IPC handlers receive a `SecretsWriter` (set / clear / has) and nothing that
 * can read a value. `getForUse` lives on the full `SecretsStore` that is handed only to main-process
 * services (LLM gateway, sources, ingestion).
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { SECRET_NAMES, type SecretName } from '../../shared/contracts/settings';
import { writePrivateFileAtomic } from '../paths';
import type { KeyWrapper } from './key-wrapper';

const FILE_VERSION = 1;

const SecretsFileSchema = z.object({
  version: z.literal(FILE_VERSION),
  /** Base64 of each `safeStorage`-wrapped value. */
  entries: z.partialRecord(z.enum(SECRET_NAMES), z.base64().max(65_536)),
});
type SecretsFile = z.infer<typeof SecretsFileSchema>;

/**
 * M4-1 (B3-05): when each secret was last used, next to the secrets file (0600). Only timestamps:
 * nothing about a value (no length, hash or prefix). Removed with the secrets on wipe.
 */
export const SECRETS_LAST_USED_FILE = 'secrets-last-used.json';
const LastUsedFileSchema = z.object({
  version: z.literal(1),
  lastUsed: z.partialRecord(z.enum(SECRET_NAMES), z.iso.datetime({ offset: true })),
});
type LastUsed = Partial<Record<SecretName, string>>;
/** A use within this long of the stored time is not written again (LLM calls come in bursts). */
const LAST_USED_WRITE_INTERVAL_MS = 60_000;

export class SecretsStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecretsStoreError';
  }
}

/** What IPC handlers may use: presence and writes, never a value. */
export interface SecretsWriter {
  set(name: SecretName, value: string): Promise<void>;
  clear(name: SecretName): Promise<void>;
  has(name: SecretName): boolean;
  /** Presence of every secret (for `settings.get`). */
  configured(): Record<SecretName, boolean>;
}

export interface SecretsStore extends SecretsWriter {
  /** Main-process only. Decrypts the secret for immediate use; null when not set. Never log it. */
  getForUse(name: SecretName, options?: GetForUseOptions): Promise<string | null>;
  /** Removes every secret (wipe, SECURITY §4.12). The store refuses writes from then on. */
  clearAll(): Promise<void>;
  /**
   * M4-1 (B3-05): when each secret was last used for a request (`getForUse`) or passed a connection
   * test (`markUsed`); null if never, or since it was replaced or cleared.
   */
  lastUsed(): Record<SecretName, string | null>;
  /** Records a use now (a successful `secrets.test`). Ignored for a secret that is not stored. */
  markUsed(name: SecretName): void;
}

export interface SecretsStoreOptions {
  file: string;
  keyWrapper: KeyWrapper;
  /** Called with each secret value seen (set or decrypted) so the log redactor can mask it verbatim. */
  onSecretValue?: (value: string) => void;
  /** Clock for the last-used times (tests). */
  now?: () => Date;
}

export interface GetForUseOptions {
  /** False: decrypt without counting it as a use (the connection test records only a success). */
  markUsed?: boolean;
}

export function createSecretsStore({ file, keyWrapper, onSecretValue, now = () => new Date() }: SecretsStoreOptions): SecretsStore {
  const lastUsedFile = join(dirname(file), SECRETS_LAST_USED_FILE);
  let lastUsedCache: LastUsed | null = null;

  function readLastUsed(): LastUsed {
    if (lastUsedCache) return lastUsedCache;
    let value: LastUsed = {};
    try {
      if (existsSync(lastUsedFile)) {
        const parsed = LastUsedFileSchema.safeParse(JSON.parse(readFileSync(lastUsedFile, 'utf8')));
        if (parsed.success) value = parsed.data.lastUsed;
      }
    } catch {
      // Unreadable: the times start over; they are informational only.
    }
    lastUsedCache = value;
    return value;
  }

  function writeLastUsed(next: LastUsed): void {
    lastUsedCache = next;
    try {
      writePrivateFileAtomic(lastUsedFile, `${JSON.stringify({ version: 1, lastUsed: next })}\n`);
    } catch {
      // Informational only: never break a request over it.
    }
  }

  function recordUse(name: SecretName): void {
    if (sealed) return;
    const at = now();
    const current = readLastUsed();
    const prev = current[name] === undefined ? Number.NEGATIVE_INFINITY : Date.parse(current[name]);
    if (Math.abs(at.getTime() - prev) < LAST_USED_WRITE_INTERVAL_MS) return;
    writeLastUsed({ ...current, [name]: at.toISOString() });
  }

  function forgetUse(name: SecretName): void {
    const current = readLastUsed();
    if (current[name] === undefined) return;
    const next = { ...current };
    delete next[name];
    writeLastUsed(next);
  }

  function read(): SecretsFile {
    if (!existsSync(file)) return { version: FILE_VERSION, entries: {} };
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      throw new SecretsStoreError('The secrets file is unreadable');
    }
    const result = SecretsFileSchema.safeParse(parsed);
    if (!result.success) throw new SecretsStoreError('The secrets file is malformed');
    return result.data;
  }

  function write(data: SecretsFile): void {
    writePrivateFileAtomic(file, `${JSON.stringify(data)}\n`);
  }

  // Serialize writes so two concurrent `set` calls cannot lose an update.
  let queue: Promise<unknown> = Promise.resolve();
  function serialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = queue.then(fn, fn);
    queue = next.catch(() => undefined);
    return next;
  }

  function notify(value: string): void {
    try {
      onSecretValue?.(value);
    } catch {
      /* the redactor hook must never break secret handling */
    }
  }

  // Set by `clearAll` (wipe): no later write may recreate the file (B1-RB04).
  let sealed = false;
  const assertOpen = () => {
    if (sealed) throw new SecretsStoreError('Rozgar is resetting');
  };

  const store: SecretsStore = {
    set(name, value) {
      return serialized(async () => {
        assertOpen();
        if (value.length === 0) throw new SecretsStoreError('A secret cannot be empty');
        notify(value);
        if (!(await keyWrapper.isAvailable())) {
          throw new SecretsStoreError('OS keychain encryption is not available');
        }
        let blob: Buffer;
        try {
          blob = await keyWrapper.wrap(value);
        } catch {
          throw new SecretsStoreError('The OS keychain refused to encrypt the secret');
        }
        assertOpen();
        const data = read();
        data.entries[name] = blob.toString('base64');
        write(data);
        // A new value has not been used yet (B3-05).
        forgetUse(name);
      });
    },
    clear(name) {
      return serialized(() => {
        assertOpen();
        const data = read();
        if (data.entries[name] !== undefined) {
          delete data.entries[name];
          write(data);
        }
        forgetUse(name);
        return Promise.resolve();
      });
    },
    clearAll() {
      sealed = true;
      lastUsedCache = {};
      return serialized(() => {
        rmSync(file, { force: true });
        rmSync(lastUsedFile, { force: true });
        return Promise.resolve();
      });
    },
    lastUsed() {
      const used = readLastUsed();
      const { entries } = read();
      return Object.fromEntries(SECRET_NAMES.map((n) => [n, entries[n] !== undefined ? (used[n] ?? null) : null])) as Record<SecretName, string | null>;
    },
    markUsed(name) {
      if (read().entries[name] === undefined) return;
      recordUse(name);
    },
    has: (name) => read().entries[name] !== undefined,
    configured() {
      const { entries } = read();
      return Object.fromEntries(SECRET_NAMES.map((n) => [n, entries[n] !== undefined])) as Record<
        SecretName,
        boolean
      >;
    },
    async getForUse(name, options?: GetForUseOptions) {
      const encoded = read().entries[name];
      if (encoded === undefined) return null;
      let value: string;
      let shouldRewrap: boolean;
      try {
        ({ value, shouldRewrap } = await keyWrapper.unwrap(Buffer.from(encoded, 'base64')));
      } catch {
        throw new SecretsStoreError(`The stored ${name} could not be decrypted; set it again in Settings`);
      }
      notify(value);
      if (shouldRewrap) await store.set(name, value);
      if (options?.markUsed !== false) recordUse(name);
      return value;
    },
  };
  return store;
}

/** Narrows a full store to the write-only view handed to IPC handlers. */
export function toSecretsWriter(store: SecretsStore): SecretsWriter {
  return {
    set: (n, v) => store.set(n, v),
    clear: (n) => store.clear(n),
    has: (n) => store.has(n),
    configured: () => store.configured(),
  };
}
