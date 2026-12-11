import { randomInt } from 'node:crypto';
import { hmacSha256Hex, safeEqual } from '../common/crypto/hashing.js';

export const CODE_TTL_MS = 15 * 60 * 1000;
export const CODE_MAX_ATTEMPTS = 5;
/** Minimum gap between two codes for the same user and purpose. */
export const CODE_RESEND_COOLDOWN_MS = 60 * 1000;

/** Uniformly random 6-digit code, leading zeros kept. */
export function generateCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

/**
 * Codes have only a million possible values, so a plain hash could be
 * reversed by brute force from a database copy. An HMAC with a server-side
 * key cannot be checked without that key.
 */
export function hashCode(pepper: string, userId: string, code: string): string {
  return hmacSha256Hex(pepper, `${userId}:${code}`);
}

export interface StoredCode {
  codeHash: string;
  expiresAt: Date;
  usedAt: Date | null;
  attempts: number;
}

export type CodeCheck =
  | { ok: true }
  | {
      ok: false;
      reason: 'used' | 'expired' | 'too_many_attempts' | 'mismatch';
    };

/**
 * Decides whether a submitted code is accepted. Pure: the caller records the
 * attempt and marks the code used. A mismatch counts as an attempt; the fifth
 * wrong attempt locks the code.
 */
export function checkCode(
  stored: StoredCode,
  submittedHash: string,
  now: Date,
): CodeCheck {
  if (stored.usedAt) return { ok: false, reason: 'used' };
  if (stored.expiresAt.getTime() <= now.getTime())
    return { ok: false, reason: 'expired' };
  if (stored.attempts >= CODE_MAX_ATTEMPTS)
    return { ok: false, reason: 'too_many_attempts' };
  if (!safeEqual(stored.codeHash, submittedHash))
    return { ok: false, reason: 'mismatch' };
  return { ok: true };
}
