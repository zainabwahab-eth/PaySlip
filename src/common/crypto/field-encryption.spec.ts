import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FieldCipher } from './field-encryption.js';

const key = randomBytes(32).toString('base64');

describe('field encryption', () => {
  const cipher = new FieldCipher(key);

  it('round-trips and never repeats a ciphertext', () => {
    const a = cipher.encrypt('70123456789');
    const b = cipher.encrypt('70123456789');
    expect(a).not.toBe(b);
    expect(a).not.toContain('70123456789');
    expect(cipher.decrypt(a)).toBe('70123456789');
  });

  it('detects tampering', () => {
    const [v, iv, tag, ct] = cipher.encrypt('22222222222').split('.');
    const flipped = Buffer.from(ct, 'base64url');
    flipped[0] ^= 1;
    expect(() =>
      cipher.decrypt([v, iv, tag, flipped.toString('base64url')].join('.')),
    ).toThrow();
  });

  it('cannot be read with another key', () => {
    expect(() =>
      new FieldCipher(randomBytes(32).toString('base64')).decrypt(
        cipher.encrypt('x'),
      ),
    ).toThrow();
  });

  it('gives a stable keyed hash that depends on the key and the kind', () => {
    expect(cipher.blindIndex('NIN', '70123456789')).toBe(
      cipher.blindIndex('NIN', '70123456789'),
    );
    expect(cipher.blindIndex('BVN', '70123456789')).not.toBe(
      cipher.blindIndex('NIN', '70123456789'),
    );
    expect(
      new FieldCipher(randomBytes(32).toString('base64')).blindIndex(
        'NIN',
        '70123456789',
      ),
    ).not.toBe(cipher.blindIndex('NIN', '70123456789'));
  });

  it('refuses a key of the wrong size', () => {
    expect(() => new FieldCipher(randomBytes(16).toString('base64'))).toThrow();
  });
});
