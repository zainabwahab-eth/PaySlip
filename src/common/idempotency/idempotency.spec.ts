import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  IDEMPOTENCY_KEY_PATTERN,
  requestHash,
} from './idempotency.js';

describe('idempotency helpers', () => {
  it('hashes bodies independently of key order', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe(
      canonicalJson({ a: { c: 3, d: 2 }, b: 1 }),
    );
    expect(requestHash('post', '/x', { a: 1, b: 2 })).toBe(
      requestHash('POST', '/x', { b: 2, a: 1 }),
    );
  });

  it('distinguishes body, path and method', () => {
    const h = requestHash('POST', '/x', { a: 1 });
    expect(requestHash('POST', '/x', { a: 2 })).not.toBe(h);
    expect(requestHash('POST', '/y', { a: 1 })).not.toBe(h);
    expect(requestHash('PATCH', '/x', { a: 1 })).not.toBe(h);
  });

  it('accepts UUID-like keys and refuses short or odd ones', () => {
    expect(
      IDEMPOTENCY_KEY_PATTERN.test('9c1f0c6e-3d2a-4f7b-9e8d-1a2b3c4d5e6f'),
    ).toBe(true);
    expect(IDEMPOTENCY_KEY_PATTERN.test('short')).toBe(false);
    expect(IDEMPOTENCY_KEY_PATTERN.test('has spaces in it')).toBe(false);
  });
});
