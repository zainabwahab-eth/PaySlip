import { describe, expect, it } from 'vitest';
import { targetProgressPercent, targetRemaining } from './wallet-rules.js';

describe('wallet target progress', () => {
  it('is null without a target', () => {
    expect(targetProgressPercent(5_000n, null)).toBeNull();
    expect(targetRemaining(5_000n, null)).toBeNull();
  });

  it('rounds down to a whole percent', () => {
    expect(targetProgressPercent(0n, 300n)).toBe(0);
    expect(targetProgressPercent(100n, 300n)).toBe(33);
    expect(targetProgressPercent(299n, 300n)).toBe(99);
    expect(targetProgressPercent(300n, 300n)).toBe(100);
  });

  it('can pass 100 when the balance is over target, and remaining stops at 0', () => {
    expect(targetProgressPercent(450n, 300n)).toBe(150);
    expect(targetRemaining(450n, 300n)).toBe(0n);
    expect(targetRemaining(100n, 300n)).toBe(200n);
  });
});
