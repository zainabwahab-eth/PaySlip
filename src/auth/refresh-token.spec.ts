import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../common/crypto/hashing.js';
import {
  decideRefresh,
  formatRefreshToken,
  newRefreshSecret,
  parseRefreshToken,
} from './refresh-token.js';

const now = new Date('2026-12-11T10:00:00Z');

describe('refresh tokens', () => {
  it('round-trips id and secret', () => {
    const id = randomUUID();
    const { secret, hash } = newRefreshSecret();
    expect(hash).toBe(sha256Hex(secret));
    expect(parseRefreshToken(formatRefreshToken(id, secret))).toEqual({
      id,
      secret,
    });
  });

  it.each([
    '',
    'nodot',
    '.secret',
    'not-a-uuid.' + 'x'.repeat(40),
    `${randomUUID()}.short`,
  ])('rejects malformed token %j', (t) =>
    expect(parseRefreshToken(t)).toBeNull(),
  );

  const { secret, hash } = newRefreshSecret();
  const row = (over = {}) => ({
    tokenHash: hash,
    expiresAt: new Date(now.getTime() + 1000),
    revokedAt: null,
    replacedById: null,
    ...over,
  });

  it('accepts a live token', () =>
    expect(decideRefresh(row(), secret, now)).toBe('valid'));
  it('rejects an unknown id', () =>
    expect(decideRefresh(null, secret, now)).toBe('invalid'));
  it('rejects an expired token', () =>
    expect(decideRefresh(row({ expiresAt: now }), secret, now)).toBe(
      'expired',
    ));

  it('flags a rotated or revoked token as reused', () => {
    expect(
      decideRefresh(row({ replacedById: randomUUID() }), secret, now),
    ).toBe('reused');
    expect(decideRefresh(row({ revokedAt: now }), secret, now)).toBe('reused');
  });

  it('never reports reuse for a wrong secret, so a guesser cannot revoke a family', () => {
    expect(
      decideRefresh(row({ revokedAt: now }), newRefreshSecret().secret, now),
    ).toBe('invalid');
  });
});
