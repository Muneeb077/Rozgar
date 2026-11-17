/** PKCE (RFC 7636, S256) and the OAuth `state` value. */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** 64 random bytes → 86 base64url characters (RFC 7636 allows 43–128). */
export function createCodeVerifier(): string {
  return randomBytes(64).toString('base64url');
}

export function codeChallengeS256(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

/** 32 random bytes of state, base64url. */
export function createState(): string {
  return randomBytes(32).toString('base64url');
}

/** Constant-time string comparison (state check). */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}
