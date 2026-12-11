import { describe, expect, it } from 'vitest';
import {
  applyEntries,
  assertBalanced,
  InsufficientBalanceError,
  LedgerInvariantError,
} from './ledger-rules.js';

describe('posting balance invariant', () => {
  it('accepts entries that sum to zero', () => {
    expect(() =>
      assertBalanced([
        { accountId: 'clearing', amount: -60_000_000n },
        { accountId: 'salary', amount: 60_000_000n },
      ]),
    ).not.toThrow();
    expect(() =>
      assertBalanced([
        { accountId: 'salary', amount: -300n },
        { accountId: 'savings', amount: 200n },
        { accountId: 'rent', amount: 100n },
      ]),
    ).not.toThrow();
  });

  it.each([
    [
      'unbalanced',
      [
        { accountId: 'a', amount: -100n },
        { accountId: 'b', amount: 99n },
      ],
    ],
    ['a single entry', [{ accountId: 'a', amount: 0n }]],
    [
      'a zero entry',
      [
        { accountId: 'a', amount: 0n },
        { accountId: 'b', amount: 0n },
      ],
    ],
    [
      'the same account twice',
      [
        { accountId: 'a', amount: -1n },
        { accountId: 'a', amount: 1n },
      ],
    ],
  ])('rejects %s', (_label, entries) => {
    expect(() => assertBalanced(entries)).toThrow(LedgerInvariantError);
  });

  it('rejects non-bigint amounts (no floats near money)', () => {
    expect(() =>
      assertBalanced([
        { accountId: 'a', amount: -1.5 as unknown as bigint },
        { accountId: 'b', amount: 1.5 as unknown as bigint },
      ]),
    ).toThrow(LedgerInvariantError);
  });
});

describe('negative balance rule', () => {
  const accounts = new Map([
    ['clearing', { type: 'PROVIDER_CLEARING' as const, balance: 0n }],
    ['salary', { type: 'USER_SALARY' as const, balance: 500n }],
    ['savings', { type: 'USER_WALLET' as const, balance: 0n }],
  ]);

  it('lets the clearing account go negative', () => {
    const next = applyEntries(accounts, [
      { accountId: 'clearing', amount: -1_000n },
      { accountId: 'salary', amount: 1_000n },
    ]);
    expect(next.get('clearing')).toBe(-1_000n);
    expect(next.get('salary')).toBe(1_500n);
  });

  it('allows spending a user balance down to exactly zero', () => {
    const next = applyEntries(accounts, [
      { accountId: 'salary', amount: -500n },
      { accountId: 'savings', amount: 500n },
    ]);
    expect(next.get('salary')).toBe(0n);
  });

  it('refuses to take a user balance below zero', () => {
    expect(() =>
      applyEntries(accounts, [
        { accountId: 'salary', amount: -501n },
        { accountId: 'savings', amount: 501n },
      ]),
    ).toThrow(InsufficientBalanceError);
  });

  it('refuses unknown accounts', () => {
    expect(() =>
      applyEntries(accounts, [
        { accountId: 'nope', amount: -1n },
        { accountId: 'salary', amount: 1n },
      ]),
    ).toThrow(LedgerInvariantError);
  });
});
