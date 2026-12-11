import { describe, expect, it } from 'vitest';
import {
  compareRules,
  MAX_AMOUNT_KOBO,
  nextRuleStatus,
  ruleBlockers,
  validateAllocation,
  type RuleState,
} from './split-rule-rules.js';

describe('validateAllocation', () => {
  it('accepts a fixed amount and a percentage in range', () => {
    expect(
      validateAllocation({ method: 'FIXED', fixedAmount: 10_000_000n }),
    ).toEqual({});
    expect(
      validateAllocation({ method: 'PERCENTAGE', percentageBps: 1 }),
    ).toEqual({});
    expect(
      validateAllocation({ method: 'PERCENTAGE', percentageBps: 10_000 }),
    ).toEqual({});
    expect(
      validateAllocation({ method: 'FIXED', fixedAmount: MAX_AMOUNT_KOBO }),
    ).toEqual({});
  });

  it('requires the value that matches the method', () => {
    expect(validateAllocation({ method: 'FIXED' })).toHaveProperty(
      'fixedAmount',
    );
    expect(validateAllocation({ method: 'PERCENTAGE' })).toHaveProperty(
      'percentageBps',
    );
  });

  it('refuses both values at once', () => {
    expect(
      validateAllocation({
        method: 'FIXED',
        fixedAmount: 100n,
        percentageBps: 10,
      }),
    ).toHaveProperty('percentageBps');
    expect(
      validateAllocation({
        method: 'PERCENTAGE',
        fixedAmount: 100n,
        percentageBps: 10,
      }),
    ).toHaveProperty('fixedAmount');
  });

  it('refuses out-of-range values', () => {
    for (const bps of [0, -1, 10_001, 12.5]) {
      expect(
        validateAllocation({ method: 'PERCENTAGE', percentageBps: bps }),
      ).toHaveProperty('percentageBps');
    }
    for (const amount of [0n, -100n, 99n, MAX_AMOUNT_KOBO + 1n]) {
      expect(
        validateAllocation({ method: 'FIXED', fixedAmount: amount }),
      ).toHaveProperty('fixedAmount');
    }
  });
});

describe('compareRules (execution order)', () => {
  const at = (s: number) => new Date(Date.UTC(2026, 11, 1, 0, 0, s));
  it('orders by priority, then the earlier createdAt, then id', () => {
    const rules = [
      { id: 'd', priority: 2, createdAt: at(1) },
      { id: 'c', priority: 1, createdAt: at(5) },
      { id: 'b', priority: 1, createdAt: at(2) },
      { id: 'a', priority: 10, createdAt: at(0) },
      { id: 'e', priority: 1, createdAt: at(2) },
    ];
    expect([...rules].sort(compareRules).map((r) => r.id)).toEqual([
      'b',
      'e',
      'c',
      'd',
      'a',
    ]);
  });
});

describe('nextRuleStatus', () => {
  it('activates drafts only; repeating is harmless', () => {
    expect(nextRuleStatus('DRAFT', 'activate')).toBe('ACTIVE');
    expect(nextRuleStatus('ACTIVE', 'activate')).toBe('same');
    expect(nextRuleStatus('PAUSED', 'activate')).toBe('invalid');
  });
  it('pauses active rules and resumes paused ones', () => {
    expect(nextRuleStatus('ACTIVE', 'pause')).toBe('PAUSED');
    expect(nextRuleStatus('PAUSED', 'pause')).toBe('same');
    expect(nextRuleStatus('DRAFT', 'pause')).toBe('invalid');
    expect(nextRuleStatus('PAUSED', 'resume')).toBe('ACTIVE');
    expect(nextRuleStatus('ACTIVE', 'resume')).toBe('same');
    expect(nextRuleStatus('DRAFT', 'resume')).toBe('invalid');
  });
});

describe('ruleBlockers', () => {
  const base: RuleState = {
    status: 'ACTIVE',
    destinationType: 'BENEFICIARY',
    method: 'FIXED',
    fixedAmount: 50_000_00n,
    destinationRemoved: false,
  };
  const limit = 1_000_000_00n;

  it('has none for an active rule of a TIER_2 user', () => {
    expect(ruleBlockers(base, 'TIER_2', limit)).toEqual([]);
  });

  it('lists every reason a rule would not run', () => {
    expect(ruleBlockers({ ...base, status: 'DRAFT' }, 'TIER_1', limit)).toEqual(
      ['draft', 'kyc_required'],
    );
    expect(
      ruleBlockers(
        { ...base, status: 'PAUSED', destinationRemoved: true },
        'TIER_2',
        limit,
      ),
    ).toEqual(['paused', 'destination_removed']);
  });

  it('flags a fixed beneficiary amount above the single-transfer limit, not a wallet one', () => {
    const big = { ...base, fixedAmount: limit + 1n };
    expect(ruleBlockers(big, 'TIER_2', limit)).toEqual([
      'over_single_transfer_limit',
    ]);
    expect(
      ruleBlockers({ ...big, destinationType: 'WALLET' }, 'TIER_2', limit),
    ).toEqual([]);
    expect(
      ruleBlockers({ ...base, fixedAmount: limit }, 'TIER_2', limit),
    ).toEqual([]);
  });
});
