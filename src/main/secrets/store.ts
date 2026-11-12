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
  getForUse(name: SecretName): Promise<string | null>;
  /** Removes every secret (wipe, SECURITY §4.12). The store refuses writes from then on. */
  clearAll(): Promise<void>;
}

export interface SecretsStoreOptions {
  file: string;
  keyWrapper: KeyWrapper;
  /** Called with each secret value seen (set or decrypted) so the log redactor can mask it verbatim. */
  onSecretValue?: (value: string) => void;
}

export function createSecretsStore({ file, keyWrapper, onSecretValue }: SecretsStoreOptions): SecretsStore {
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
        return Promise.resolve();
      });
    },
    clearAll() {
      sealed = true;
      return serialized(() => {
        rmSync(file, { force: true });
        return Promise.resolve();
      });
    },
    has: (name) => read().entries[name] !== undefined,
    configured() {
      const { entries } = read();
      return Object.fromEntries(SECRET_NAMES.map((n) => [n, entries[n] !== undefined])) as Record<
        SecretName,
        boolean
      >;
    },
    async getForUse(name) {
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
