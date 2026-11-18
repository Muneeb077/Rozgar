/**
 * Random 256-bit keys stored only in wrapped form (`db.key.enc`, `field.key.enc`; SECURITY §4.1).
 */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { writePrivateFileAtomic } from '../paths';
import { KeyWrapperError, type KeyWrapper } from './key-wrapper';

export const KEY_BYTES = 32;
const KEY_HEX = /^[0-9a-f]{64}$/;

export interface LoadKeyOptions {
  /** Create a new key when the file is missing (first run). Default true. */
  create?: boolean;
}

/**
 * Returns the 32-byte key wrapped in `file`, creating (and wrapping) a random one on first run.
 * Throws `KeyWrapperError` when the keychain is unavailable, the blob does not unwrap, or the
 * unwrapped value is not a 256-bit hex key. Error messages never contain key material.
 */
export async function loadOrCreateWrappedKey(
  file: string,
  wrapper: KeyWrapper,
  options: LoadKeyOptions = {},
): Promise<Buffer> {
  if (!(await wrapper.isAvailable())) {
    throw new KeyWrapperError('OS keychain encryption is not available');
  }
  if (!existsSync(file)) {
    if (options.create === false) throw new KeyWrapperError('A required key file is missing', 'missing');
    const key = randomBytes(KEY_BYTES);
    writePrivateFileAtomic(file, await wrapper.wrap(key.toString('hex')));
    return key;
  }
  const { value, shouldRewrap } = await wrapper.unwrap(readFileSync(file));
  if (!KEY_HEX.test(value)) throw new KeyWrapperError('A stored key is malformed', 'malformed');
  if (shouldRewrap) writePrivateFileAtomic(file, await wrapper.wrap(value));
  return Buffer.from(value, 'hex');
}
