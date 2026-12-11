import { describe, expect, it } from 'vitest';
import {
  CODE_MAX_ATTEMPTS,
  checkCode,
  generateCode,
  hashCode,
} from './codes.js';

const now = new Date('2026-12-11T10:00:00Z');
const later = new Date(now.getTime() + 60_000);

describe('verification codes', () => {
  it('generates 6 digits, keeping leading zeros', () => {
    for (let i = 0; i < 200; i++) expect(generateCode()).toMatch(/^\d{6}$/);
  });

  it('binds the hash to the pepper and the user', () => {
    const h = hashCode('pepper', 'user-1', '123456');
    expect(hashCode('pepper', 'user-1', '123456')).toBe(h);
    expect(hashCode('other', 'user-1', '123456')).not.toBe(h);
    expect(hashCode('pepper', 'user-2', '123456')).not.toBe(h);
  });

  const stored = (over = {}) => ({
    codeHash: hashCode('p', 'u', '111111'),
    expiresAt: later,
    usedAt: null,
    attempts: 0,
    ...over,
  });

  it('accepts the right code', () => {
    expect(checkCode(stored(), hashCode('p', 'u', '111111'), now)).toEqual({
      ok: true,
    });
  });

  it('rejects a wrong code as a mismatch', () => {
    expect(checkCode(stored(), hashCode('p', 'u', '222222'), now)).toEqual({
      ok: false,
      reason: 'mismatch',
    });
  });

  it('rejects used, expired and locked codes even when the code is right', () => {
    const right = hashCode('p', 'u', '111111');
    expect(checkCode(stored({ usedAt: now }), right, now)).toMatchObject({
      reason: 'used',
    });
    expect(checkCode(stored({ expiresAt: now }), right, now)).toMatchObject({
      reason: 'expired',
    });
    expect(
      checkCode(stored({ attempts: CODE_MAX_ATTEMPTS }), right, now),
    ).toMatchObject({
      reason: 'too_many_attempts',
    });
  });
});
