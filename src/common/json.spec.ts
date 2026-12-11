import { bigintReplacer } from './json.js';

describe('bigintReplacer', () => {
  it('serialises kobo BigInts as exact JSON integers', () => {
    expect(
      JSON.stringify(
        { amount: 60_000_000_00n, currency: 'NGN' },
        bigintReplacer,
      ),
    ).toBe('{"amount":6000000000,"currency":"NGN"}');
  });

  it('keeps negative ledger amounts exact', () => {
    expect(JSON.stringify({ amount: -150_000n }, bigintReplacer)).toBe(
      '{"amount":-150000}',
    );
  });

  it('falls back to a string instead of losing precision', () => {
    const huge = BigInt(Number.MAX_SAFE_INTEGER) + 2n;
    expect(JSON.stringify({ v: huge }, bigintReplacer)).toBe(
      `{"v":"${huge.toString()}"}`,
    );
  });

  it('leaves other values alone', () => {
    expect(JSON.stringify({ a: 1.5, b: 'x', c: null }, bigintReplacer)).toBe(
      '{"a":1.5,"b":"x","c":null}',
    );
  });
});
