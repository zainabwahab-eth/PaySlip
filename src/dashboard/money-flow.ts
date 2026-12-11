import type {
  LedgerAccountType,
  PostingKind,
} from '../generated/prisma/enums.js';

/** One ledger group: the sum of a user's entries of one posting kind on one account type in one month. */
export interface FlowRow {
  month: string;
  kind: PostingKind;
  accountType: LedgerAccountType;
  amount: bigint;
}

export interface MonthFlow {
  month: string;
  salaryReceived: bigint;
  toWallets: bigint;
  fromWallets: bigint;
  toBeneficiaries: bigint;
  fees: bigint;
  returned: bigint;
}

const empty = (month: string): MonthFlow => ({
  month,
  salaryReceived: 0n,
  toWallets: 0n,
  fromWallets: 0n,
  toBeneficiaries: 0n,
  fees: 0n,
  returned: 0n,
});

/**
 * Turns ledger groups into a month's flow. Only completed movements count:
 * money held for a transfer (TRANSFER_RESERVE) is in transit, not sent, and a
 * failed transfer's release cancels nothing here because it was never counted.
 * Moves into wallets are allocations, never income.
 */
export function monthFlows(rows: FlowRow[], months: string[]): MonthFlow[] {
  const by = new Map(months.map((m) => [m, empty(m)]));
  for (const r of rows) {
    const f = by.get(r.month);
    if (!f) continue;
    const key = `${r.kind}:${r.accountType}`;
    switch (key) {
      case 'SALARY_IN:USER_SALARY':
        f.salaryReceived += r.amount;
        break;
      case 'WALLET_ALLOCATION:USER_WALLET':
        f.toWallets += r.amount;
        break;
      case 'WALLET_TO_SALARY:USER_WALLET':
        f.fromWallets -= r.amount;
        break;
      case 'TRANSFER_SETTLE:USER_PAYOUT_PENDING':
        f.toBeneficiaries -= r.amount;
        break;
      case 'FEE:USER_PAYOUT_PENDING':
        f.fees -= r.amount;
        break;
      case 'TRANSFER_REVERSAL:USER_SALARY':
        f.returned += r.amount;
        break;
    }
  }
  return months.map((m) => by.get(m)!);
}

/** The last `count` Lagos months ending with `current` ("2026-12"), oldest first. */
export function lastMonths(current: string, count: number): string[] {
  const [y, m] = current.split('-').map(Number);
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - (count - 1 - i), 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  });
}

export type Granularity = 'day' | 'month';

/**
 * Every period from `from` to `to` (Lagos dates, inclusive), oldest first:
 * "2026-12-01" per day, or "2026-12" per month.
 */
export function periodsBetween(
  from: string,
  to: string,
  granularity: Granularity,
): string[] {
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  const out: string[] = [];
  if (granularity === 'month') {
    for (let i = 0; ; i++) {
      const d = new Date(Date.UTC(fy, fm - 1 + i, 1));
      if (d.getUTCFullYear() * 12 + d.getUTCMonth() > ty * 12 + tm - 1) break;
      out.push(d.toISOString().slice(0, 7));
    }
    return out;
  }
  const end = Date.UTC(ty, tm - 1, td);
  for (let t = Date.UTC(fy, fm - 1, fd); t <= end; t += 86_400_000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}
