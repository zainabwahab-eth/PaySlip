import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { AppException } from '../common/errors/app.exception.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import {
  endOfLagosDate,
  lagosDate,
  startOfLagosDate,
  startOfLagosMonth,
} from '../common/lagos-time.js';
import { payCycleOf } from '../common/money.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ExecutionsService } from '../split-engine/executions.service.js';
import { SplitEngineService } from '../split-engine/split-engine.service.js';
import { ExecutionListQueryDto } from '../split-engine/split.dto.js';
import { TransactionQueryService } from '../transactions/transaction-query.service.js';
import { nextExpectedSalaryDate } from '../users/salary-date.js';
import type {
  CashFlowDto,
  CashFlowPointDto,
  CashFlowQueryDto,
  DashboardDto,
  MonthFlowDto,
  SetupDto,
} from './dashboard.dto.js';
import {
  type FlowRow,
  type Granularity,
  lastMonths,
  type MonthFlow,
  monthFlows,
  periodsBetween,
} from './money-flow.js';

const MONTHS = 6;
const RECENT = 5;
const MAX_POINTS: Record<Granularity, number> = { day: 92, month: 24 };
const PERIOD_FORMAT: Record<Granularity, Prisma.Sql> = {
  day: Prisma.sql`'YYYY-MM-DD'`,
  month: Prisma.sql`'YYYY-MM'`,
};

/** The home screen (PRD FR-21). Every amount comes from the ledger. */
@Injectable()
export class DashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly executions: ExecutionsService,
    private readonly transactions: TransactionQueryService,
    private readonly engine: SplitEngineService,
  ) {}

  async get(userId: string, now = new Date()): Promise<DashboardDto> {
    const recentQuery = Object.assign(new ExecutionListQueryDto(), {
      page: 1,
      limit: RECENT,
    });
    const [
      user,
      balances,
      flows,
      wallets,
      ruleCounts,
      destinations,
      executions,
      recent,
      partition,
    ] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        include: { salaryAccount: true },
      }),
      this.ledger.userBalances(userId),
      this.flows(userId, now),
      this.prisma.wallet.findMany({
        where: { userId, status: 'ACTIVE' },
        include: { ledgerAccount: { select: { balance: true } } },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.splitRule.groupBy({
        by: ['status'],
        where: { userId, deletedAt: null },
        _count: true,
      }),
      this.prisma.beneficiary.count({ where: { userId, deletedAt: null } }),
      this.executions.list(userId, recentQuery),
      this.transactions.recent(userId, RECENT),
      this.engine.partition(userId),
    ]);

    const activeRules =
      ruleCounts.find((r) => r.status === 'ACTIVE')?._count ?? 0;
    const anyRule = ruleCounts.reduce((s, r) => s + r._count, 0) > 0;
    const runNowBlocker =
      user.tier !== 'TIER_2'
        ? 'kyc_required'
        : activeRules === 0
          ? 'no_active_rules'
          : balances.salary <= 0n
            ? 'nothing_to_split'
            : null;
    const sa = user.salaryAccount;
    const nextSalary = user.expectedSalaryDay
      ? nextExpectedSalaryDate(user.expectedSalaryDay, now)
      : null;

    return {
      firstName: user.firstName,
      tier: user.tier,
      salaryAccount: sa
        ? {
            status: sa.status,
            bankName: sa.bankName,
            accountNumber: sa.accountNumber,
            accountName: sa.accountName,
          }
        : null,
      balances: {
        salary: balances.salary,
        wallets: balances.wallets,
        inTransit: balances.payoutPending,
        total: balances.salary + balances.wallets + balances.payoutPending,
      },
      thisMonth: flows[flows.length - 1],
      monthly: flows,
      nextExpectedSalaryDate: nextSalary
        ? { date: nextSalary, label: 'expected' }
        : null,
      // Splits run when salary arrives, so the next one is expected on payday,
      // and only if a rule is active.
      nextExpectedSplitDate:
        nextSalary && activeRules > 0
          ? { date: nextSalary, label: 'expected' }
          : null,
      canRunNow: runNowBlocker === null,
      runNowBlocker,
      activeRules,
      setup: setup({
        identity: user.tier === 'TIER_2',
        salaryAccount: sa?.status === 'ACTIVE',
        salaryIncome:
          user.employerName !== null &&
          user.monthlySalaryAmount !== null &&
          user.expectedSalaryDay !== null,
        destination: wallets.length > 0 || destinations > 0,
        rule: anyRule,
        ruleActive: activeRules > 0,
      }),
      salaryPartition: partition,
      walletSummary: {
        total: balances.wallets,
        activeWallets: wallets.length,
        targetWallets: wallets.filter((w) => w.targetAmount !== null).length,
      },
      wallets: wallets.map((w) => ({
        id: w.id,
        name: w.name,
        category: w.category,
        accentColor: w.color,
        balance: w.ledgerAccount?.balance ?? 0n,
        targetAmount: w.targetAmount,
      })),
      recentExecutions: executions.items,
      recentTransactions: recent,
    };
  }

  /**
   * Cash flow over any range, per day or per month, with the same rules as
   * the dashboard: only movements between `from` and `to` count.
   */
  async cashFlow(
    userId: string,
    q: CashFlowQueryDto,
    now = new Date(),
  ): Promise<CashFlowDto> {
    const g = q.granularity;
    const to = q.to ?? lagosDate(now);
    const from =
      q.from ??
      (g === 'day'
        ? lagosDate(new Date(startOfLagosDate(to).getTime() - 29 * 86_400_000))
        : `${lastMonths(to.slice(0, 7), 6)[0]}-01`);
    const periods = periodsBetween(from, to, g);
    if (periods.length === 0 || periods.length > MAX_POINTS[g]) {
      throw new AppException(
        ErrorCode.INVALID_DATE_RANGE,
        `\`from\` must be on or before \`to\`, with at most ${MAX_POINTS.day} days or ${MAX_POINTS.month} months.`,
        HttpStatus.BAD_REQUEST,
      );
    }
    const rows = await this.grouped(
      userId,
      startOfLagosDate(from),
      endOfLagosDate(to),
      PERIOD_FORMAT[g],
    );
    const points = monthFlows(rows, periods).map(withTotal).map(toPoint);
    // The same rows under one key give the totals for the whole range.
    const range = `${from}..${to}`;
    const [totals] = monthFlows(
      rows.map((r) => ({ ...r, month: range })),
      [range],
    )
      .map(withTotal)
      .map(toPoint);
    return { from, to, granularity: g, points, totals };
  }

  /** Six months of ledger movement in one grouped query. */
  private async flows(userId: string, now: Date): Promise<MonthFlowDto[]> {
    const months = lastMonths(payCycleOf(now), MONTHS);
    const since = startOfLagosMonth(now, MONTHS - 1);
    const rows = await this.grouped(userId, since, null, PERIOD_FORMAT.month);
    return monthFlows(rows, months).map(withTotal);
  }

  /** A user's ledger entries summed per period, posting kind and account type. */
  private async grouped(
    userId: string,
    since: Date,
    until: Date | null,
    format: Prisma.Sql,
  ): Promise<FlowRow[]> {
    const upper = until
      ? Prisma.sql`AND e."createdAt" < ${until}`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<
      {
        month: string;
        kind: FlowRow['kind'];
        type: FlowRow['accountType'];
        amount: bigint;
      }[]
    >(Prisma.sql`
      SELECT to_char(e."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Africa/Lagos', ${format}) AS month,
             p.kind, a.type, SUM(e.amount)::bigint AS amount
      FROM "LedgerEntry" e
      JOIN "Posting" p ON p.id = e."postingId"
      JOIN "LedgerAccount" a ON a.id = e."ledgerAccountId"
      WHERE a."userId" = ${userId}::uuid AND e."createdAt" >= ${since} ${upper}
      GROUP BY 1, 2, 3`);
    return rows.map((r) => ({
      month: r.month,
      kind: r.kind,
      accountType: r.type,
      amount: BigInt(r.amount),
    }));
  }
}

function withTotal(f: MonthFlow): MonthFlowDto {
  return { ...f, totalAllocated: f.toWallets + f.toBeneficiaries + f.fees };
}

function toPoint({ month, ...rest }: MonthFlowDto): CashFlowPointDto {
  return { period: month, ...rest };
}

function setup(s: {
  identity: boolean;
  salaryAccount: boolean;
  salaryIncome: boolean;
  destination: boolean;
  rule: boolean;
  ruleActive: boolean;
}): SetupDto {
  const steps = [
    { key: 'SIGN_UP', title: 'Create your PaySplit account', done: true },
    { key: 'VERIFY_IDENTITY', title: 'Verify your identity', done: s.identity },
    {
      key: 'SALARY_ACCOUNT',
      title: 'Get your salary account number',
      done: s.salaryAccount,
    },
    {
      key: 'SALARY_INCOME',
      title: 'Add your employer, monthly salary and salary day',
      done: s.salaryIncome,
    },
    {
      key: 'ADD_DESTINATION',
      title: 'Create a wallet or add a beneficiary',
      done: s.destination,
    },
    { key: 'CREATE_RULE', title: 'Create a split rule', done: s.rule },
    {
      key: 'ACTIVATE_RULE',
      title: 'Activate a split rule',
      done: s.ruleActive,
    },
  ];
  const done = steps.filter((x) => x.done).length;
  return {
    percent: Math.floor((done * 100) / steps.length),
    complete: done === steps.length,
    steps,
  };
}
