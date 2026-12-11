import { describe, expect, it } from 'vitest';
import {
  directionOf,
  nextStep,
  statusLabel,
  TYPES_BY_DIRECTION,
} from './transaction-view.js';

describe('transaction view helpers', () => {
  it('internal wallet moves are neither income nor spending', () => {
    expect(directionOf('WALLET_ALLOCATION')).toBe('INTERNAL');
    expect(directionOf('WALLET_TO_SALARY')).toBe('INTERNAL');
    expect(directionOf('SALARY_IN')).toBe('IN');
    expect(directionOf('BENEFICIARY_TRANSFER')).toBe('OUT');
    expect(directionOf('FEE')).toBe('OUT');
    expect(directionOf('REVERSAL')).toBe('IN');
  });

  it('the direction filter covers every type exactly once', () => {
    const all = Object.values(TYPES_BY_DIRECTION).flat();
    expect(new Set(all).size).toBe(all.length);
    for (const [dir, types] of Object.entries(TYPES_BY_DIRECTION))
      for (const t of types) expect(directionOf(t)).toBe(dir);
  });

  it('an unknown outcome is never labelled failed', () => {
    expect(statusLabel('PROCESSING')).toBe('Processing');
    expect(nextStep('BENEFICIARY_TRANSFER', 'PROCESSING', true)).toMatch(
      /confirming/,
    );
    expect(nextStep('BENEFICIARY_TRANSFER', 'SUCCESSFUL', false)).toBeNull();
    expect(nextStep('WALLET_ALLOCATION', 'SUCCESSFUL', false)).toBeNull();
  });
});
