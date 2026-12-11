import { Injectable } from '@nestjs/common';
import {
  endOfLagosDate,
  startOfLagosDate,
  startOfLagosMonth,
} from '../common/lagos-time.js';
import type { CashFlowPointDto } from '../dashboard/dashboard.dto.js';
import { DashboardService } from '../dashboard/dashboard.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { percentChange, percentOf, previousPeriod } from './analytics-rules.js';
import type {
  AnalyticsCashFlowDto,
  AnalyticsCashFlowQueryDto,
  AnalyticsRangeDto,
  AnalyticsSummaryDto,
} from './analytics.dto.js';

/**
 * The Analytics screen. Amounts come from the dashboard's ledger query, so
 * the two screens always agree; counts come from salary payments and split
 * allocations.
 */
@Injectable()
export class AnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly dashboard: DashboardService,
  ) {}

  async cashFlow(
    userId: string,
    q: AnalyticsCashFlowQueryDto,
    now = new Date(),
  ): Promise<AnalyticsCashFlowDto> {
    const current = await this.dashboard.cashFlow(
      userId,
      { from: q.from, to: q.to, granularity: q.granularity },
      now,
    );
    const before = previousPeriod(current.from, current.to);
    // The previous period may cover one more calendar month than allowed;
    // without it there is simply no comparison.
    const previous = await this.dashboard
      .cashFlow(userId, { ...before, granularity: 'month' }, now)
      .then((r) => r.totals)
      .catch(() => null);
    const t = current.totals;
    return {
      from: current.from,
      to: current.to,
      granularity: current.granularity,
      points: current.points,
      totals: current.totals,
      previousTotals: previous,
      change: {
        salaryReceived: previous
          ? percentChange(t.salaryReceived, previous.salaryReceived)
          : null,
        toWallets: previous
          ? percentChange(t.toWallets, previous.toWallets)
          : null,
        toBeneficiaries: previous
          ? percentChange(t.toBeneficiaries, previous.toBeneficiaries)
          : null,
        totalAllocated: previous
          ? percentChange(t.totalAllocated, previous.totalAllocated)
          : null,
      },
    };
  }

  async summary(
    userId: string,
    q: AnalyticsRangeDto,
    now = new Date(),
  ): Promise<AnalyticsSummaryDto> {
    const flow = await this.dashboard.cashFlow(
      userId,
      { from: q.from, to: q.to, granularity: 'month' },
      now,
    );
    const range = {
      gte: startOfLagosDate(flow.from),
      lt: endOfLagosDate(flow.to),
    };
    const [payments, processed, allocations, activeRules, paidRules, wallets] =
      await Promise.all([
        this.prisma.salaryPayment.count({
          where: { userId, receivedAt: range },
        }),
        this.prisma.salaryPayment.count({
          where: { userId, receivedAt: range, status: 'PROCESSED' },
        }),
        this.prisma.splitAllocation.groupBy({
          by: ['status'],
          where: { execution: { userId }, createdAt: range },
          _count: true,
        }),
        this.prisma.splitRule.count({
          where: { userId, status: 'ACTIVE', deletedAt: null },
        }),
        this.prisma.splitAllocation.findMany({
          where: {
            status: 'SUCCESSFUL',
            createdAt: { gte: startOfLagosMonth(now) },
            rule: { userId, status: 'ACTIVE', deletedAt: null },
          },
          distinct: ['ruleId'],
          select: { ruleId: true },
        }),
        this.prisma.wallet.findMany({
          where: { userId, status: 'ACTIVE', targetAmount: { not: null } },
          select: {
            targetAmount: true,
            ledgerAccount: { select: { balance: true } },
          },
        }),
      ]);
    const count = (s: string) =>
      allocations.find((a) => a.status === s)?._count ?? 0;
    const settled = count('SUCCESSFUL');
    const skipped = count('SKIPPED');
    const failed = count('FAILED');
    const returned = count('REVERSED');
    const finished = settled + skipped + failed + returned;
    const t: CashFlowPointDto = flow.totals;
    const distributed = t.toWallets + t.toBeneficiaries;
    return {
      from: flow.from,
      to: flow.to,
      inflow: {
        amount: t.salaryReceived,
        payments,
        settledPercent: payments ? Math.floor((processed * 100) / payments) : 0,
      },
      distributed: {
        amount: distributed,
        ratioPercent: percentOf(distributed, t.salaryReceived),
      },
      ruleExecution: {
        successPercent: finished ? Math.floor((settled * 100) / finished) : 0,
        settled,
        held: count('PENDING'),
        skipped,
        failed,
        returned,
      },
      targetAttainment: {
        percent: activeRules
          ? Math.floor((paidRules.length * 100) / activeRules)
          : 0,
        activeRules,
        met: paidRules.length,
        walletsWithTarget: wallets.length,
        walletTargetsReached: wallets.filter(
          (w) => (w.ledgerAccount?.balance ?? 0n) >= (w.targetAmount ?? 0n),
        ).length,
      },
    };
  }
}
