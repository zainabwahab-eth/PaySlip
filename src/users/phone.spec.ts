import { describe, expect, it } from 'vitest';
import { normalisePhone } from './phone.js';

describe('phone numbers', () => {
  it.each([
    ['08031234567', '+2348031234567'],
    ['0803 123 4567', '+2348031234567'],
    ['+2349031234567', '+2349031234567'],
    ['2347031234567', '+2347031234567'],
  ])('normalises Nigerian %s', (input, out) =>
    expect(normalisePhone('NG', input)).toBe(out),
  );

  it.each(['0803123456', '06031234567', '+44791112345', 'abc'])(
    'rejects %s for NG',
    (input) => expect(normalisePhone('NG', input)).toBeNull(),
  );

  it('accepts E.164 for other countries', () => {
    expect(normalisePhone('GB', '+447911123456')).toBe('+447911123456');
    expect(normalisePhone('GB', '07911123456')).toBeNull();
  });
});
