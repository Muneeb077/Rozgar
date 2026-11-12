/**
 * Shared fakes for the M1-1 security-core tests: a deterministic `KeyWrapper`, temp dirs and the
 * migrations folder.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KeyWrapper } from '../../src/main/secrets/key-wrapper';

export const MIGRATIONS_FOLDER = join(import.meta.dirname, '..', '..', 'src', 'main', 'db', 'migrations');

export interface FakeKeyWrapper extends KeyWrapper {
  available: boolean;
  /** Make the next unwraps report a rotated OS key. */
  rotate: boolean;
  wrapCalls: number;
}

/**
 * Stands in for `safeStorage`: real AES-256-CBC with a per-instance random key, so a blob from one
 * instance (one "OS user") does not unwrap in another, and blobs never contain the plaintext.
 */
export function fakeKeyWrapper(osKey: Buffer = randomBytes(32)): FakeKeyWrapper {
  const w: FakeKeyWrapper = {
    available: true,
    rotate: false,
    wrapCalls: 0,
    isAvailable: () => Promise.resolve(w.available),
    wrap(plaintext) {
      w.wrapCalls += 1;
      // AES-GCM (authenticated): a wrong key always fails. With AES-CBC, ~1 in 256 wrong-key
      // decryptions passed the padding check and returned garbage, a flaky "another keychain" test.
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', osKey, iv);
      const body = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
      return Promise.resolve(Buffer.concat([Buffer.from('FAKEv2'), iv, c.getAuthTag(), body]));
    },
    unwrap(blob) {
      try {
        if (blob.subarray(0, 6).toString() !== 'FAKEv2') throw new Error('bad');
        const d = createDecipheriv('aes-256-gcm', osKey, blob.subarray(6, 18));
        d.setAuthTag(blob.subarray(18, 34));
        const value = Buffer.concat([d.update(blob.subarray(34)), d.final()]).toString('utf8');
        return Promise.resolve({ value, shouldRewrap: w.rotate });
      } catch {
        return Promise.reject(new Error('fake keychain: cannot decrypt'));
      }
    },
  };
  return w;
}

export function tempDir(prefix = 'rozgar-test-'): { dir: string; cleanup(): void } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
