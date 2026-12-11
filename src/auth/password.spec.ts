import { describe, expect, it } from 'vitest';
import {
  PASSWORD_PATTERN,
  dummyPasswordHash,
  hashPassword,
  verifyPassword,
} from './password.js';

describe('passwords', () => {
  it('hashes with argon2id and verifies', async () => {
    const h = await hashPassword('Str0ngPass');
    expect(h.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(h, 'Str0ngPass')).toBe(true);
    expect(await verifyPassword(h, 'Str0ngPasS')).toBe(false);
  });

  it('treats a garbage hash as a failed check, not an error', async () => {
    expect(await verifyPassword('not-a-hash', 'x')).toBe(false);
  });

  it('keeps one dummy hash for unknown emails', async () => {
    expect(await dummyPasswordHash()).toBe(await dummyPasswordHash());
  });

  it.each([
    ['Str0ngPass', true],
    ['short1A', false],
    ['alllowercase1', false],
    ['ALLUPPERCASE1', false],
    ['NoDigitsHere', false],
  ])('pattern: %s → %s', (pw, ok) =>
    expect(PASSWORD_PATTERN.test(pw)).toBe(ok),
  );
});
