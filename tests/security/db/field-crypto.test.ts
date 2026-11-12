/** M1-1 field-level encryption (SECURITY §4.1) for `profile.value_encrypted`. */
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initDatabase } from '../../../src/main/db/client';
import { FieldCryptoError, createFieldCipher } from '../../../src/main/db/field-crypto';
import { profile } from '../../../src/main/db/schema';
import { createAppPaths, preparePrivateDirs } from '../../../src/main/paths';
import { loadOrCreateWrappedKey } from '../../../src/main/secrets/wrapped-key';
import { MIGRATIONS_FOLDER, fakeKeyWrapper, tempDir } from '../../helpers/security-core';

describe('field cipher (AES-256-GCM)', () => {
  const key = randomBytes(32);
  const c = createFieldCipher(key);

  it('round-trips strings and JSON', () => {
    expect(c.decrypt(c.encrypt('salary 95k', 'salary'), 'salary')).toBe('salary 95k');
    expect(c.decryptJson(c.encryptJson({ selfId: 'prefer_not' }, 'selfId'), 'selfId')).toEqual({ selfId: 'prefer_not' });
  });

  it('uses a fresh IV each time and never contains the plaintext', () => {
    const a = c.encrypt('same', 'f');
    const b = c.encrypt('same', 'f');
    expect(a.equals(b)).toBe(false);
    expect(a.includes('same')).toBe(false);
    expect(a[0]).toBe(1);
  });

  it('fails on wrong key, wrong field (AAD), tampering and truncation', () => {
    const blob = c.encrypt('secret', 'salary');
    expect(() => createFieldCipher(randomBytes(32)).decrypt(blob, 'salary')).toThrow(FieldCryptoError);
    expect(() => c.decrypt(blob, 'selfId')).toThrow(FieldCryptoError);
    const tampered = Buffer.from(blob);
    tampered[tampered.length - 1]! ^= 1;
    expect(() => c.decrypt(tampered, 'salary')).toThrow(FieldCryptoError);
    expect(() => c.decrypt(blob.subarray(0, 10), 'salary')).toThrow(FieldCryptoError);
    expect(() => c.decrypt(Buffer.concat([Buffer.from([9]), blob.subarray(1)]), 'salary')).toThrow(/format/);
  });

  it('rejects keys that are not 256-bit', () => {
    expect(() => createFieldCipher(randomBytes(16))).toThrow(FieldCryptoError);
  });

  it('errors never include plaintext or key material', () => {
    try {
      c.decrypt(c.encrypt('TOPSECRET', 'a'), 'b');
    } catch (err) {
      expect((err as Error).message).not.toMatch(/TOPSECRET|[0-9a-f]{32}/);
    }
  });
});

describe('field key + profile column', () => {
  let tmp: ReturnType<typeof tempDir>;
  beforeEach(() => {
    tmp = tempDir('rozgar-field-');
  });
  afterEach(() => tmp.cleanup());

  it('uses a second wrapped key, separate from the DB key; values stay encrypted in the DB', async () => {
    const paths = createAppPaths(tmp.dir);
    preparePrivateDirs(paths);
    const wrapper = fakeKeyWrapper();
    const db = await initDatabase({ paths, keyWrapper: wrapper, migrationsFolder: MIGRATIONS_FOLDER });
    const fieldKey = await loadOrCreateWrappedKey(paths.fieldKeyFile, wrapper);
    expect(existsSync(paths.fieldKeyFile)).toBe(true);
    expect(readFileSync(paths.fieldKeyFile).equals(readFileSync(paths.dbKeyFile))).toBe(false);
    const c = createFieldCipher(fieldKey);
    db.orm.insert(profile).values({ field: 'salary', valueEncrypted: c.encryptJson({ min: 90000 }, 'salary') }).run();
    const row = db.orm.select().from(profile).get()!;
    // Even with the DB decrypted, the column is ciphertext.
    expect(row.valueEncrypted.includes('90000')).toBe(false);
    expect(c.decryptJson(row.valueEncrypted, 'salary')).toEqual({ min: 90000 });
    // Same key on reload.
    expect((await loadOrCreateWrappedKey(paths.fieldKeyFile, wrapper)).equals(fieldKey)).toBe(true);
    db.close();
  });
});
