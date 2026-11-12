/**
 * Field-level encryption for the most sensitive profile values (`profile.value_encrypted`,
 * SECURITY §4.1): AES-256-GCM with its own key (`field.key.enc`), on top of the encrypted database, so
 * those values stay protected in a decrypted dump or debug export.
 *
 * Blob layout: `version (1 byte = 1) | iv (12) | auth tag (16) | ciphertext`. The caller passes an
 * associated-data label (e.g. the profile field name) so a blob copied to another field fails to open.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { KEY_BYTES } from '../secrets/wrapped-key';

const VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = 1 + IV_BYTES + TAG_BYTES;

export class FieldCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FieldCryptoError';
  }
}

export interface FieldCipher {
  encrypt(plaintext: string, aad: string): Buffer;
  decrypt(blob: Uint8Array, aad: string): string;
  encryptJson(value: unknown, aad: string): Buffer;
  decryptJson(blob: Uint8Array, aad: string): unknown;
}

export function createFieldCipher(key: Uint8Array): FieldCipher {
  if (key.length !== KEY_BYTES) throw new FieldCryptoError('Field key must be 256 bits');
  const k = Buffer.from(key);

  function encrypt(plaintext: string, aad: string): Buffer {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', k, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), ct]);
  }

  function decrypt(blob: Uint8Array, aad: string): string {
    const buf = Buffer.from(blob);
    if (buf.length < HEADER_BYTES || buf[0] !== VERSION) {
      throw new FieldCryptoError('Encrypted field has an unknown format');
    }
    const iv = buf.subarray(1, 1 + IV_BYTES);
    const tag = buf.subarray(1 + IV_BYTES, HEADER_BYTES);
    try {
      const decipher = createDecipheriv('aes-256-gcm', k, iv, { authTagLength: TAG_BYTES });
      decipher.setAAD(Buffer.from(aad, 'utf8'));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(buf.subarray(HEADER_BYTES)), decipher.final()]).toString('utf8');
    } catch {
      throw new FieldCryptoError('Encrypted field could not be decrypted');
    }
  }

  return {
    encrypt,
    decrypt,
    encryptJson: (value, aad) => encrypt(JSON.stringify(value), aad),
    decryptJson: (blob, aad) => JSON.parse(decrypt(blob, aad)) as unknown,
  };
}
