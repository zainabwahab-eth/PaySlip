import { describe, expect, it } from 'vitest';
import {
  calculateSplit,
  percentageOf,
  type SplitContext,
  type SplitRuleInput,
} from './split-calculator.js';
import { executionStatus } from './execution-status.js';

const NAIRA = 100n;
const t0 = new Date('2026-12-01T09:00:00Z');
const later = (s: number) => new Date(t0.getTime() + s * 1000);

function rule(
  id: string,
  over: Partial<SplitRuleInput> & Pick<SplitRuleInput, 'priority'>,
): SplitRuleInput {
  return {
    id,
    createdAt: t0,
    destinationType: 'WALLET',
    method: 'FIXED',
    fixedAmount: null,
    percentageBps: null,
    destinationAvailable: true,
    ...over,
  };
}
const fixed = (
  id: string,
  priority: number,
  naira: number,
  dest: 'WALLET' | 'BENEFICIARY' = 'WALLET',
  over: Partial<SplitRuleInput> = {},
) =>
  rule(id, {
    priority,
    method: 'FIXED',
    fixedAmount: BigInt(naira) * NAIRA,
    destinationType: dest,
    ...over,
  });
const pct = (
  id: string,
  priority: number,
  bps: number,
  dest: 'WALLET' | 'BENEFICIARY' = 'WALLET',
  over: Partial<SplitRuleInput> = {},
) =>
  rule(id, {
    priority,
    method: 'PERCENTAGE',
    percentageBps: bps,
    destinationType: dest,
    ...over,
  });

function ctx(
  salaryNaira: number,
  over: Partial<SplitContext> = {},
): SplitContext {
  const kobo = BigInt(salaryNaira) * NAIRA;
  return {
    baseKobo: kobo,
    availableKobo: kobo,
    transferFeeKobo: 0n,
    canTransfer: true,
    singleTransferLimitKobo: 1_000_000n * NAIRA,
    dailyRemainingKobo: 5_000_000n * NAIRA,
    ...over,
  };
}

/** The PRD's worked example: P1 Mum ₦100k, P2 Rent 10%, P3 Brother ₦50k, P4 Savings ₦200k. */
const prdRules = [
  fixed('mum', 1, 100_000, 'BENEFICIARY'),
  pct('rent', 2, 1000),
  fixed('brother', 3, 50_000, 'BENEFICIARY'),
  fixed('savings', 4, 200_000),
];

const summary = (p: ReturnType<typeof calculateSplit>) =>
  p.allocations.map((a) => [
    a.ruleId,
    a.outcome,
    a.amount / NAIRA,
    a.skipReason,
  ]);

describe('calculateSplit: worked examples', () => {
  it('₦600,000 salary funds every rule and leaves ₦190,000', () => {
    const plan = calculateSplit(prdRules, ctx(600_000));
    expect(summary(plan)).toEqual([
      ['mum', 'ALLOCATE', 100_000n, null],
      ['rent', 'ALLOCATE', 60_000n, null],
      ['brother', 'ALLOCATE', 50_000n, null],
      ['savings', 'ALLOCATE', 200_000n, null],
    ]);
    expect(plan.remaining).toBe(190_000n * NAIRA);
    expect(plan.totalToBeneficiaries).toBe(150_000n * NAIRA);
    expect(plan.totalToWallets).toBe(260_000n * NAIRA);
  });

  it('₦300,000 salary skips Savings (₦200k requested, ₦120k available) and leaves ₦120,000', () => {
    const plan = calculateSplit(prdRules, ctx(300_000));
    expect(summary(plan)).toEqual([
      ['mum', 'ALLOCATE', 100_000n, null],
      ['rent', 'ALLOCATE', 30_000n, null],
      ['brother', 'ALLOCATE', 50_000n, null],
      ['savings', 'SKIP', 0n, 'INSUFFICIENT_FUNDS'],
    ]);
    const savings = plan.allocations[3];
    expect(savings.requested).toBe(200_000n * NAIRA);
    expect(savings.availableBefore).toBe(120_000n * NAIRA);
    expect(plan.remaining).toBe(120_000n * NAIRA);
  });
});

describe('calculateSplit: ordering', () => {
  it('runs by priority, then by earlier createdAt, regardless of input order', () => {
    const plan = calculateSplit(
      [
        fixed('p2-late', 2, 10, 'WALLET', { createdAt: later(60) }),
        fixed('p1', 1, 10),
        fixed('p2-early', 2, 10, 'WALLET', { createdAt: later(1) }),
      ],
      ctx(1_000),
    );
    expect(plan.allocations.map((a) => a.ruleId)).toEqual([
      'p1',
      'p2-early',
      'p2-late',
    ]);
  });

  it('a tie on priority goes to the earlier rule when funds run short', () => {
    const plan = calculateSplit(
      [
        fixed('newer', 1, 80, 'WALLET', { createdAt: later(5) }),
        fixed('older', 1, 80, 'WALLET', { createdAt: later(1) }),
      ],
      ctx(100),
    );
    expect(summary(plan)).toEqual([
      ['older', 'ALLOCATE', 80n, null],
      ['newer', 'SKIP', 0n, 'INSUFFICIENT_FUNDS'],
    ]);
  });
});

describe('calculateSplit: amounts', () => {
  it('rounds percentages down to the kobo', () => {
    // 33.33% of 100,001 kobo = 33,330.33 kobo → 33,330 kobo.
    expect(percentageOf(100_001n, 3333)).toBe(33_330n);
    expect(percentageOf(100_001n, 3333) * 10_000n).toBeLessThanOrEqual(
      100_001n * 3333n,
    );
    expect(percentageOf(99n, 1)).toBe(0n);
    const plan = calculateSplit([pct('a', 1, 3333)], {
      ...ctx(0),
      baseKobo: 100_001n,
      availableKobo: 100_001n,
    });
    expect(plan.allocations[0].amount).toBe(33_330n);
  });

  it('keeps the percentage base fixed as rules execute', () => {
    const plan = calculateSplit(
      [fixed('first', 1, 500), pct('half', 2, 5000), pct('tenth', 3, 1000)],
      ctx(1_000),
    );
    // 50% and 10% of the original ₦1,000, not of what is left.
    expect(summary(plan)).toEqual([
      ['first', 'ALLOCATE', 500n, null],
      ['half', 'ALLOCATE', 500n, null],
      ['tenth', 'SKIP', 0n, 'INSUFFICIENT_FUNDS'],
    ]);
  });

  it('never pays a rule partly and continues with the next rule after a skip', () => {
    const plan = calculateSplit(
      [fixed('big', 1, 900), fixed('small', 2, 300), fixed('fits', 3, 200)],
      ctx(500),
    );
    expect(summary(plan)).toEqual([
      ['big', 'SKIP', 0n, 'INSUFFICIENT_FUNDS'],
      ['small', 'ALLOCATE', 300n, null],
      ['fits', 'ALLOCATE', 200n, null],
    ]);
    expect(plan.remaining).toBe(0n);
  });

  it('allocates a rule that exactly uses up the funds', () => {
    const plan = calculateSplit([fixed('all', 1, 500)], ctx(500));
    expect(plan.allocations[0].outcome).toBe('ALLOCATE');
    expect(plan.remaining).toBe(0n);
  });

  it('skips a rule whose amount rounds down to zero', () => {
    const plan = calculateSplit([pct('tiny', 1, 1)], {
      ...ctx(0),
      baseKobo: 99n,
      availableKobo: 99n,
    });
    expect(summary(plan)).toEqual([['tiny', 'SKIP', 0n, 'ZERO_AMOUNT']]);
  });

  it('can use a base different from the available funds (salary vs what is left)', () => {
    const plan = calculateSplit([pct('half', 1, 5000)], {
      ...ctx(1_000),
      availableKobo: 400n * NAIRA,
    });
    expect(summary(plan)).toEqual([['half', 'SKIP', 0n, 'INSUFFICIENT_FUNDS']]);
    expect(plan.allocations[0].requested).toBe(500n * NAIRA);
  });
});

describe('calculateSplit: beneficiaries', () => {
  it('skips beneficiary rules for a user who may not transfer, but still funds wallets', () => {
    const plan = calculateSplit(
      [fixed('mum', 1, 100, 'BENEFICIARY'), fixed('save', 2, 100)],
      ctx(1_000, { canTransfer: false }),
    );
    expect(summary(plan)).toEqual([
      ['mum', 'SKIP', 0n, 'INELIGIBLE'],
      ['save', 'ALLOCATE', 100n, null],
    ]);
  });

  it('skips a transfer over the single-transfer limit', () => {
    const plan = calculateSplit(
      [fixed('big', 1, 600, 'BENEFICIARY'), fixed('ok', 2, 500, 'BENEFICIARY')],
      ctx(10_000, { singleTransferLimitKobo: 500n * NAIRA }),
    );
    expect(summary(plan)).toEqual([
      ['big', 'SKIP', 0n, 'LIMIT_EXCEEDED'],
      ['ok', 'ALLOCATE', 500n, null],
    ]);
  });

  it('skips a transfer that would pass the daily limit, counting earlier transfers in the run', () => {
    const plan = calculateSplit(
      [
        fixed('a', 1, 300, 'BENEFICIARY'),
        fixed('b', 2, 300, 'BENEFICIARY'),
        fixed('c', 3, 200, 'BENEFICIARY'),
      ],
      ctx(10_000, { dailyRemainingKobo: 500n * NAIRA }),
    );
    expect(summary(plan)).toEqual([
      ['a', 'ALLOCATE', 300n, null],
      ['b', 'SKIP', 0n, 'LIMIT_EXCEEDED'],
      ['c', 'ALLOCATE', 200n, null],
    ]);
  });

  it('reserves the estimated fee and skips a transfer when amount + fee does not fit', () => {
    const plan = calculateSplit(
      [
        fixed('mum', 1, 100, 'BENEFICIARY'),
        fixed('bro', 2, 100, 'BENEFICIARY'),
      ],
      ctx(0, {
        baseKobo: 20_000n,
        availableKobo: 20_000n + 5_000n,
        transferFeeKobo: 5_000n,
      }),
    );
    expect(summary(plan)).toEqual([
      ['mum', 'ALLOCATE', 100n, null],
      ['bro', 'SKIP', 0n, 'INSUFFICIENT_FUNDS'],
    ]);
    expect(plan.allocations[0].fee).toBe(5_000n);
    expect(plan.totalFees).toBe(5_000n);
    expect(plan.remaining).toBe(10_000n);
  });

  it('does not reserve a fee for wallet allocations', () => {
    const plan = calculateSplit([fixed('save', 1, 100)], {
      ...ctx(100),
      transferFeeKobo: 5_000n,
    });
    expect(plan.allocations[0]).toMatchObject({ outcome: 'ALLOCATE', fee: 0n });
  });

  it('skips a rule whose wallet or beneficiary was removed', () => {
    const plan = calculateSplit(
      [
        fixed('gone', 1, 100, 'BENEFICIARY', { destinationAvailable: false }),
        fixed('save', 2, 100),
      ],
      ctx(1_000),
    );
    expect(summary(plan)).toEqual([
      ['gone', 'SKIP', 0n, 'DESTINATION_REMOVED'],
      ['save', 'ALLOCATE', 100n, null],
    ]);
  });
});

describe('calculateSplit: invariants', () => {
  it('returns no allocations and keeps everything when there are no active rules', () => {
    const plan = calculateSplit([], ctx(5_000));
    expect(plan.allocations).toEqual([]);
    expect(plan.remaining).toBe(5_000n * NAIRA);
  });

  it('never allocates more than is available, whatever the rules', () => {
    // A deterministic pseudo-random sweep over rule sets and amounts.
    let seed = 42;
    const rand = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % n;
    };
    for (let i = 0; i < 500; i++) {
      const rules: SplitRuleInput[] = Array.from({ length: rand(8) }, (_, k) =>
        rand(2)
          ? fixed(
              `f${k}`,
              1 + rand(10),
              1 + rand(400_000),
              rand(2) ? 'WALLET' : 'BENEFICIARY',
            )
          : pct(
              `p${k}`,
              1 + rand(10),
              1 + rand(10_000),
              rand(2) ? 'WALLET' : 'BENEFICIARY',
            ),
      );
      const available = BigInt(rand(1_000_000)) * NAIRA;
      const plan = calculateSplit(rules, {
        ...ctx(0),
        baseKobo: BigInt(rand(1_000_000)) * NAIRA,
        availableKobo: available,
        transferFeeKobo: BigInt(rand(3)) * 2_500n,
      });
      const spent =
        plan.totalToWallets + plan.totalToBeneficiaries + plan.totalFees;
      expect(spent + plan.remaining).toBe(available);
      expect(plan.remaining).toBeGreaterThanOrEqual(0n);
      for (const a of plan.allocations)
        expect([0n, a.requested]).toContain(a.amount);
    }
  });

  it('rejects negative amounts', () => {
    expect(() =>
      calculateSplit([], { ...ctx(0), availableKobo: -1n }),
    ).toThrow();
  });
});

describe('executionStatus', () => {
  it('is PENDING while any transfer is awaiting confirmation', () => {
    expect(executionStatus(['SUCCESSFUL', 'PENDING', 'SKIPPED'])).toBe(
      'PENDING',
    );
  });
  it('is SUCCESSFUL when every allocation succeeded', () => {
    expect(executionStatus(['SUCCESSFUL', 'SUCCESSFUL'])).toBe('SUCCESSFUL');
  });
  it('is PARTIALLY_COMPLETED when some succeeded and others were skipped, failed or reversed', () => {
    expect(executionStatus(['SUCCESSFUL', 'SKIPPED'])).toBe(
      'PARTIALLY_COMPLETED',
    );
    expect(executionStatus(['SUCCESSFUL', 'FAILED'])).toBe(
      'PARTIALLY_COMPLETED',
    );
    expect(executionStatus(['SUCCESSFUL', 'REVERSED'])).toBe(
      'PARTIALLY_COMPLETED',
    );
  });
  it('is FAILED when nothing succeeded', () => {
    expect(executionStatus(['SKIPPED', 'FAILED'])).toBe('FAILED');
    expect(executionStatus([])).toBe('FAILED');
  });
});
