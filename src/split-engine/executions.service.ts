import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import type { SplitExecutionStatus } from '../generated/prisma/enums.js';
import { AppException } from '../common/errors/app.exception.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import { formatNaira } from '../common/money.js';
import {
  NotificationsService,
  NotificationType,
} from '../notifications/notifications.service.js';
import { splitSummaryEmail } from '../notifications/templates.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  executionStatus,
  FINAL_EXECUTION_STATUSES,
} from './execution-status.js';
import type {
  ExecutionListQueryDto,
  RuleHistoryEntryDto,
  SplitAllocationDto,
  SplitExecutionDetailDto,
  SplitExecutionDto,
} from './split.dto.js';

type Tx = Prisma.TransactionClient;

const detailInclude = {
  salaryPayment: { select: { amount: true } },
  allocations: {
    orderBy: { position: 'asc' },
    include: {
      transaction: { select: { reference: true } },
      transfer: {
        select: {
          reference: true,
          status: true,
          bankName: true,
          accountNumberMasked: true,
          accountName: true,
          fee: true,
          failureReason: true,
        },
      },
    },
  },
} satisfies Prisma.SplitExecutionInclude;

type ExecutionWithDetail = Prisma.SplitExecutionGetPayload<{
  include: typeof detailInclude;
}>;

const STATUS_LABEL: Record<string, string> = {
  SUCCESSFUL: 'done',
  PENDING: 'pending',
  FAILED: 'failed',
  SKIPPED: 'skipped',
  REVERSED: 'returned',
};

/** Split history: reads, status recomputation and the summary email. */
@Injectable()
export class ExecutionsService {
  private readonly logger = new Logger(ExecutionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  async list(
    userId: string,
    q: ExecutionListQueryDto,
  ): Promise<{ items: SplitExecutionDto[]; total: number }> {
    const where: Prisma.SplitExecutionWhereInput = {
      userId,
      ...(q.status && { status: q.status }),
      ...(q.trigger && { trigger: q.trigger }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.splitExecution.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: q.skip,
        take: q.limit,
        include: {
          salaryPayment: { select: { amount: true } },
          _count: { select: { allocations: true } },
        },
      }),
      this.prisma.splitExecution.count({ where }),
    ]);
    return {
      items: rows.map((r) => this.toDto(r, r._count.allocations)),
      total,
    };
  }

  async detail(userId: string, id: string): Promise<SplitExecutionDetailDto> {
    const row = await this.prisma.splitExecution.findFirst({
      where: { id, userId },
      include: detailInclude,
    });
    if (!row)
      throw new AppException(
        ErrorCode.NOT_FOUND,
        'Split execution not found.',
        HttpStatus.NOT_FOUND,
      );
    return this.toDetail(row);
  }

  async ruleHistory(ruleId: string, take = 20): Promise<RuleHistoryEntryDto[]> {
    const rows = await this.prisma.splitAllocation.findMany({
      where: { ruleId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
      include: {
        execution: { select: { id: true, reference: true, trigger: true } },
        transaction: { select: { reference: true } },
      },
    });
    return rows.map((a) => ({
      executionId: a.execution.id,
      executionReference: a.execution.reference,
      trigger: a.execution.trigger,
      date: a.createdAt,
      requestedAmount: a.requestedAmount,
      allocatedAmount: a.allocatedAmount,
      status: a.status,
      skipReason: a.skipReason,
      reason: a.reasonDetail,
      transactionReference: a.transaction?.reference ?? null,
    }));
  }

  /**
   * Recomputes an execution's status from its allocations, inside the
   * caller's transaction. Returns whether it just became final (so the caller
   * sends the summary email after committing).
   */
  async recompute(
    tx: Tx,
    executionId: string,
  ): Promise<{ status: SplitExecutionStatus; becameFinal: boolean }> {
    const [execution, allocations] = await Promise.all([
      tx.splitExecution.findUniqueOrThrow({
        where: { id: executionId },
        select: { status: true },
      }),
      tx.splitAllocation.findMany({
        where: { executionId },
        select: { status: true },
      }),
    ]);
    const status = executionStatus(allocations.map((a) => a.status));
    if (status === execution.status) return { status, becameFinal: false };
    const final = FINAL_EXECUTION_STATUSES.includes(status);
    await tx.splitExecution.update({
      where: { id: executionId },
      data: { status, ...(final && { completedAt: new Date() }) },
    });
    return {
      status,
      becameFinal:
        final && !FINAL_EXECUTION_STATUSES.includes(execution.status),
    };
  }

  /** "Your salary was split" email, once per execution (dedupe key). Never throws. */
  async sendSummary(executionId: string): Promise<void> {
    try {
      const row = await this.prisma.splitExecution.findUniqueOrThrow({
        where: { id: executionId },
        include: {
          user: { select: { email: true, firstName: true } },
          allocations: { orderBy: { position: 'asc' } },
        },
      });
      if (!FINAL_EXECUTION_STATUSES.includes(row.status)) return;
      await this.notifications.send({
        userId: row.userId,
        to: row.user.email,
        type: NotificationType.SPLIT_SUMMARY,
        dedupeKey: `split_summary:${row.id}`,
        target: { type: 'SPLIT_EXECUTION', id: row.id },
        email: splitSummaryEmail(row.user.firstName, {
          trigger: row.trigger,
          reference: row.reference,
          status: row.status,
          available: formatNaira(row.availableAmount),
          toWallets: formatNaira(row.totalToWallets),
          toBeneficiaries: formatNaira(row.totalToBeneficiaries),
          remaining: formatNaira(row.remainingAmount),
          lines: row.allocations.map((a) => ({
            name: a.destinationName,
            amount: formatNaira(
              a.status === 'SKIPPED' ? a.requestedAmount : a.allocatedAmount,
            ),
            status: STATUS_LABEL[a.status] ?? a.status.toLowerCase(),
          })),
        }),
      });
    } catch (err) {
      this.logger.warn(
        { executionId, err: (err as Error).message },
        'Split summary email failed',
      );
    }
  }

  toDetail(row: ExecutionWithDetail): SplitExecutionDetailDto {
    return Object.assign(this.toDto(row, row.allocations.length), {
      allocations: row.allocations.map((a): SplitAllocationDto => ({
        id: a.id,
        position: a.position,
        ruleId: a.ruleId,
        ruleName: a.ruleName,
        destination: {
          type: a.destinationType,
          id: (a.walletId ?? a.beneficiaryId)!,
          name: a.destinationName,
        },
        method: a.method,
        fixedAmount: a.fixedAmount,
        percentageBps: a.percentageBps,
        priority: a.priority,
        requestedAmount: a.requestedAmount,
        allocatedAmount: a.allocatedAmount,
        availableBefore: a.availableBefore,
        status: a.status,
        skipReason: a.skipReason,
        reason: a.reasonDetail,
        transactionReference: a.transaction?.reference ?? null,
        transfer: a.transfer,
      })),
    });
  }

  private toDto(
    r: Omit<ExecutionWithDetail, 'allocations'>,
    allocationCount: number,
  ): SplitExecutionDto {
    return {
      id: r.id,
      reference: r.reference,
      trigger: r.trigger,
      status: r.status,
      currency: 'NGN',
      salaryAmount: r.salaryPayment?.amount ?? null,
      payCycle: r.payCycle,
      baseAmount: r.baseAmount,
      availableAmount: r.availableAmount,
      totalToWallets: r.totalToWallets,
      totalToBeneficiaries: r.totalToBeneficiaries,
      totalFees: r.totalFees,
      remainingAmount: r.remainingAmount,
      allocationCount,
      createdAt: r.createdAt,
      completedAt: r.completedAt,
    };
  }
}
