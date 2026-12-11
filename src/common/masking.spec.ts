import { describe, expect, it } from 'vitest';
import { maskEmail, maskTail } from './masking.js';

describe('masking', () => {
  it('masks emails', () => {
    expect(maskEmail('alice@example.com')).toBe('al****@example.com');
    expect(maskEmail('a@x.io')).toBe('a****@x.io');
    expect(maskEmail('bad')).toBe('****');
  });
  it('masks all but the tail', () => {
    expect(maskTail('22222222222')).toBe('*******2222');
    expect(maskTail('123')).toBe('***');
  });
});
