/**
 * `KeyWrapper` encrypts small strings with a key held by the OS (SECURITY §4.1/§4.2). Production uses
 * Electron `safeStorage` (macOS Keychain, Windows DPAPI); tests inject a fake. Only the wrapped blob is
 * ever written to disk.
 */

export interface UnwrapResult {
  value: string;
  /** The OS key was rotated; the caller should wrap `value` again and replace the stored blob. */
  shouldRewrap: boolean;
}

export interface KeyWrapper {
  isAvailable(): Promise<boolean>;
  wrap(plaintext: string): Promise<Buffer>;
  unwrap(blob: Buffer): Promise<UnwrapResult>;
  /**
   * Removes the OS-held key itself (wipe, SECURITY §4.12). Resolves true when it was removed, false
   * when it could not be. Absent when this platform/build cannot remove it.
   */
  destroy?(): Promise<boolean>;
}

/** The subset of Electron's `safeStorage` used here (Electron 45 async API). */
export interface SafeStorageLike {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(plainText: string): Promise<Buffer>;
  decryptStringAsync(encrypted: Buffer): Promise<{ shouldReEncrypt: boolean; result: string }>;
}

/**
 * Why a key could not be used. `unwrap` / `malformed`: a stored key did not open with the key now in
 * the OS keychain (the keychain item was deleted or replaced, the data came from another account, or
 * the user denied keychain access); `unavailable` / `wrap`: the keychain could not be used at all.
 */
export type KeyWrapperFailure = 'unavailable' | 'wrap' | 'unwrap' | 'malformed' | 'missing';

/** Thrown when the OS keychain is unavailable or a blob cannot be unwrapped. Never carries the value. */
export class KeyWrapperError extends Error {
  readonly reason: KeyWrapperFailure;
  constructor(message: string, reason: KeyWrapperFailure = 'unavailable') {
    super(message);
    this.name = 'KeyWrapperError';
    this.reason = reason;
  }
}

export interface SafeStorageWrapperOptions {
  /**
   * Electron has no API to delete the `safeStorage` key. On macOS the caller can pass a function that
   * deletes the `<app> Safe Storage` keychain item. Without it, wipe still deletes every blob the key
   * wrapped, so the item is left holding a key that protects nothing. On Windows the key is DPAPI-
   * wrapped inside `Local State` in userData, which the wipe removes.
   */
  destroyOsKey?: () => Promise<boolean>;
}

export function createSafeStorageKeyWrapper(safeStorage: SafeStorageLike, options: SafeStorageWrapperOptions = {}): KeyWrapper {
  const { destroyOsKey } = options;
  return {
    ...(destroyOsKey ? { destroy: destroyOsKey } : {}),
    isAvailable: () => safeStorage.isAsyncEncryptionAvailable(),
    async wrap(plaintext) {
      try {
        return await safeStorage.encryptStringAsync(plaintext);
      } catch {
        throw new KeyWrapperError('The OS keychain refused to encrypt data', 'wrap');
      }
    },
    async unwrap(blob) {
      try {
        const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(blob);
        return { value: result, shouldRewrap: shouldReEncrypt };
      } catch {
        throw new KeyWrapperError('The OS keychain could not decrypt stored data', 'unwrap');
      }
    },
  };
}
