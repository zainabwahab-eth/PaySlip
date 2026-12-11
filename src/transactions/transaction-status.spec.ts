import { describe, expect, it } from 'vitest';
import type { TransactionStatus } from '../generated/prisma/enums.js';
import { allowedFrom, canTransition } from './transaction-status.js';

describe('transaction status transitions', () => {
  it('moves forward', () => {
    expect(canTransition('PENDING', 'PROCESSING')).toBe(true);
    expect(canTransition('PROCESSING', 'SUCCESSFUL')).toBe(true);
    expect(canTransition('PROCESSING', 'FAILED')).toBe(true);
    expect(canTransition('PENDING', 'FAILED')).toBe(true);
  });

  it('never regresses after a final status', () => {
    const all: TransactionStatus[] = [
      'PENDING',
      'PROCESSING',
      'SUCCESSFUL',
      'FAILED',
      'REVERSED',
    ];
    for (const to of all) {
      expect(canTransition('FAILED', to)).toBe(false);
      expect(canTransition('REVERSED', to)).toBe(false);
    }
    expect(canTransition('SUCCESSFUL', 'PROCESSING')).toBe(false);
    expect(canTransition('SUCCESSFUL', 'FAILED')).toBe(false);
    expect(canTransition('PROCESSING', 'PENDING')).toBe(false);
  });

  it('allows SUCCESSFUL → REVERSED only', () => {
    expect(canTransition('SUCCESSFUL', 'REVERSED')).toBe(true);
    expect(allowedFrom('REVERSED')).toEqual(['SUCCESSFUL']);
    expect(canTransition('PROCESSING', 'REVERSED')).toBe(false);
  });

  it('a late "succeeded" after "failed" is ignored', () => {
    expect(allowedFrom('SUCCESSFUL')).not.toContain('FAILED');
  });
});
