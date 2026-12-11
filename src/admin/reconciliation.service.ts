import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  PAYMENT_PROVIDER,
  type PaymentProvider,
} from '../providers/payment-provider.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { Fields } from './admin.dto.js';
import {
  type AccountReconStatus,
  overallStatus,
  reconcileAccount,
} from './reconciliation-rules.js';
import type {
  ReconAccountDto,
  ReconciliationDto,
} from './reconciliation.dto.js';

/** HePaid is read a few wallets at a time (shared sandbox key, rate limits). */
const CONCURRENCY = 4;

/** A response row whose status is still the narrow union. */
type ReconRow = Fields<ReconAccountDto> & { status: AccountReconStatus };

interface UserTotals {
  userId: string;
  salary: bigint;
  wallets: bigint;
  payoutPending: bigint;
}

/**
 * Read-only check that PaySplit's books agree with each other and with the
 * money actually held at HePaid (PROJECT.md §6.4). Nothing is corrected
 * automatically: a mismatch is reported for a person to investigate.
 */
@Injectable()
export class ReconciliationService {
  private readonly logger = new Logger(ReconciliationService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  async run(userId?: string): Promise<ReconciliationDto> {
    const checkedAt = new Date();
    const [unbalanced, drift, totals, clearing] = await Promise.all([
      this.prisma.$queryRaw<{ n: bigint }[]>`
        SELECT COUNT(*)::bigint AS n FROM (
          SELECT "postingId" FROM "LedgerEntry"
          GROUP BY "postingId" HAVING SUM(amount) <> 0
        ) p`,
      this.prisma.$queryRaw<{ n: bigint }[]>`
        SELECT COUNT(*)::bigint AS n FROM "LedgerAccount" la
        WHERE la.balance <> COALESCE(
          (SELECT SUM(e.amount) FROM "LedgerEntry" e WHERE e."ledgerAccountId" = la.id), 0)`,
      this.prisma.$queryRaw<UserTotals[]>`
        SELECT la."userId" AS "userId",
          COALESCE(SUM(e.amount) FILTER (WHERE la.type = 'USER_SALARY'), 0)::bigint AS salary,
          COALESCE(SUM(e.amount) FILTER (WHERE la.type = 'USER_WALLET'), 0)::bigint AS wallets,
          COALESCE(SUM(e.amount) FILTER (WHERE la.type = 'USER_PAYOUT_PENDING'), 0)::bigint AS "payoutPending"
        FROM "LedgerAccount" la
        LEFT JOIN "LedgerEntry" e ON e."ledgerAccountId" = la.id
        WHERE la."userId" IS NOT NULL
        GROUP BY la."userId"`,
      this.prisma.$queryRaw<{ total: bigint | null }[]>`
        SELECT SUM(e.amount)::bigint AS total FROM "LedgerEntry" e
        JOIN "LedgerAccount" la ON la.id = e."ledgerAccountId"
        WHERE la.type = 'PROVIDER_CLEARING'`,
    ]);

    const byUser = new Map(totals.map((t) => [t.userId, t]));
    const customerTotal = totals.reduce(
      (s, t) => s + t.salary + t.wallets + t.payoutPending,
      0n,
    );
    const providerClearing = clearing[0]?.total ?? 0n;

    const salaryAccounts = await this.prisma.salaryAccount.findMany({
      where: { status: 'ACTIVE', ...(userId && { userId }) },
      include: {
        user: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
      },
      orderBy: { createdAt: 'asc' },
    });
    const open = await this.prisma.transfer.groupBy({
      by: ['userId'],
      where: {
        status: { in: ['QUEUED', 'SUBMITTED'] },
        userId: { in: salaryAccounts.map((a) => a.userId) },
      },
      _count: true,
    });
    const openByUser = new Map(open.map((o) => [o.userId, o._count]));

    const accounts = await mapLimit(salaryAccounts, CONCURRENCY, async (a) => {
      const t = byUser.get(a.userId);
      const salary = t?.salary ?? 0n;
      const wallets = t?.wallets ?? 0n;
      const payoutPending = t?.payoutPending ?? 0n;
      const ledgerTotal = salary + wallets + payoutPending;
      let balance: { available: bigint; inTransit: bigint } | null = null;
      try {
        balance =
          (await this.provider.getWallet(a.providerReference))?.balance ?? null;
      } catch (err) {
        this.logger.warn(
          `reconciliation: could not read wallet for user ${a.userId}: ${(err as Error).message}`,
        );
      }
      const openTransfers = openByUser.get(a.userId) ?? 0;
      const r = reconcileAccount({
        ledgerTotal,
        provider: balance,
        openTransfers,
      });
      const row: ReconRow = {
        userId: a.userId,
        name: `${a.user.firstName} ${a.user.lastName}`,
        email: a.user.email,
        walletReference: a.providerReference,
        ledgerSalary: salary,
        ledgerWallets: wallets,
        ledgerPayoutPending: payoutPending,
        ledgerTotal,
        hepaidAvailable: balance?.available ?? null,
        hepaidInTransit: balance?.inTransit ?? null,
        hepaidTotal: r.providerTotal,
        difference: r.difference,
        openTransfers,
        status: r.status,
        explanation: r.explanation,
      };
      return row;
    });

    const unreachable = accounts.filter(
      (a) => a.status === 'UNREACHABLE',
    ).length;
    // The platform-wide HePaid comparison only means something for a full check.
    const hepaidTotal =
      userId || unreachable > 0
        ? null
        : accounts.reduce((s, a) => s + (a.hepaidTotal ?? 0n), 0n);
    const clearingMatchesCustomers = customerTotal === -providerClearing;
    const status = overallStatus({
      unbalancedPostings: Number(unbalanced[0]?.n ?? 0n),
      cachedBalanceDrift: Number(drift[0]?.n ?? 0n),
      clearingMatchesUsers: clearingMatchesCustomers,
      accounts: accounts.map((a) => a.status),
    });
    if (status === 'MISMATCH') {
      this.logger.error(
        `reconciliation: MISMATCH (${accounts.filter((a) => a.status === 'MISMATCH').length} account(s))`,
      );
    }

    return {
      checkedAt,
      status,
      ledger: {
        unbalancedPostings: Number(unbalanced[0]?.n ?? 0n),
        cachedBalanceDrift: Number(drift[0]?.n ?? 0n),
        customerTotal,
        providerClearing,
        clearingMatchesCustomers,
      },
      provider: {
        walletsChecked: accounts.length,
        walletsUnreachable: unreachable,
        hepaidTotal,
        differenceFromClearing:
          hepaidTotal === null ? null : hepaidTotal + providerClearing,
      },
      accounts,
    };
  }
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return out;
}
