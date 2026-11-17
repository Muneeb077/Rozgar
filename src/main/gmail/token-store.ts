/**
 * Gmail refresh token at rest (SECURITY §4.2/§4.7): `userData/gmail.enc.json` (0600, atomic write)
 * holds one `KeyWrapper` (OS keychain / DPAPI) blob with the refresh token and the account metadata
 * (the address is personal data, so it is wrapped too). It is a separate file, not a `SecretName`, so
 * the renderer can never set or clear it through `secrets.*`. The wipe deletes it with the rest of
 * userData; `GmailService.wipe()` revokes the token first.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { z } from 'zod';
import { writePrivateFileAtomic } from '../paths';
import type { KeyWrapper } from '../secrets/key-wrapper';

export const GMAIL_TOKEN_FILE = 'gmail.enc.json';

/** Old refresh tokens kept for a revoke retry (newest kept when there are more). */
export const MAX_UNREVOKED_TOKENS = 5;

export const StoredGmailAccountSchema = z.object({
  refreshToken: z.string().min(1).max(4096),
  email: z.string().max(320),
  connectedAt: z.iso.datetime({ offset: true }),
  scopes: z.array(z.string().max(200)).max(20),
  /** Set when Google rejected the refresh token (invalid_grant). */
  reconnectNeeded: z.boolean().default(false),
  /**
   * Refresh tokens of earlier sign-ins that Google has not confirmed as revoked (the revoke call on
   * reconnect failed, B2-B07). Retried on the next connect and on disconnect.
   */
  unrevoked: z.array(z.string().min(1).max(4096)).max(MAX_UNREVOKED_TOKENS).default([]),
});
export type StoredGmailAccount = z.infer<typeof StoredGmailAccountSchema>;

const FileSchema = z.object({ version: z.literal(1), blob: z.base64().max(65_536) });

export interface GmailTokenStore {
  load(): Promise<StoredGmailAccount | null>;
  save(account: StoredGmailAccount): Promise<void>;
  remove(): void;
}

export function createGmailTokenStore(file: string, keyWrapper: KeyWrapper): GmailTokenStore {
  return {
    async load() {
      if (!existsSync(file)) return null;
      try {
        const parsed = FileSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
        const { value } = await keyWrapper.unwrap(Buffer.from(parsed.blob, 'base64'));
        return StoredGmailAccountSchema.parse(JSON.parse(value));
      } catch {
        // Unreadable (other OS key, corrupted): treat as not connected; the user connects again.
        return null;
      }
    },
    async save(account) {
      const blob = await keyWrapper.wrap(JSON.stringify(StoredGmailAccountSchema.parse(account)));
      writePrivateFileAtomic(file, `${JSON.stringify({ version: 1, blob: blob.toString('base64') })}\n`);
    },
    remove() {
      rmSync(file, { force: true });
    },
  };
}
