import { randomToken, safeEqual, sha256Hex } from '../common/crypto/hashing.js';

/**
 * A refresh token is `<id>.<secret>`: the id finds the row, the 256-bit
 * secret proves possession. Only SHA-256(secret) is stored; with that much
 * entropy a fast hash is safe.
 */
export function newRefreshSecret(): { secret: string; hash: string } {
  const secret = randomToken(32);
  return { secret, hash: sha256Hex(secret) };
}

export function formatRefreshToken(id: string, secret: string): string {
  return `${id}.${secret}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseRefreshToken(
  token: string,
): { id: string; secret: string } | null {
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const id = token.slice(0, dot);
  const secret = token.slice(dot + 1);
  if (!UUID.test(id) || secret.length < 32) return null;
  return { id, secret };
}

export interface StoredRefreshToken {
  tokenHash: string;
  expiresAt: Date;
  revokedAt: Date | null;
  replacedById: string | null;
}

export type RefreshDecision =
  | 'valid'
  /** Unknown token or wrong secret: reject, nothing else to do. */
  | 'invalid'
  | 'expired'
  /** Correct secret, but the token was already rotated or revoked: someone is replaying it. Revoke the family. */
  | 'reused';

/** Pure decision for a presented refresh token. `stored` is null when no row matched the id. */
export function decideRefresh(
  stored: StoredRefreshToken | null,
  secret: string,
  now: Date,
): RefreshDecision {
  if (!stored) return 'invalid';
  // Check the secret first: a wrong secret proves nothing, so it must not
  // be able to revoke someone else's session family.
  if (!safeEqual(stored.tokenHash, sha256Hex(secret))) return 'invalid';
  if (stored.revokedAt || stored.replacedById) return 'reused';
  if (stored.expiresAt.getTime() <= now.getTime()) return 'expired';
  return 'valid';
}
