import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { AdminPayinRun } from '../generated/prisma/client.js';
import { AuditAction, AuditService } from '../audit/audit.service.js';
import { AppConfigService } from '../config/app-config.service.js';
import { maskTail } from '../common/masking.js';
import { AppException } from '../common/errors/app.exception.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import { payCycleOf } from '../common/money.js';
import type { RequestMeta } from '../common/request-meta.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ProviderRejectedError } from '../providers/provider.error.js';
import { PAYMENT_PROVIDER } from '../providers/payment-provider.js';
import type { PaymentProvider } from '../providers/payment-provider.js';
import { SalaryIntakeService } from '../salary-intake/salary-intake.service.js';
import { ExecutionsService } from '../split-engine/executions.service.js';
import { SplitEngineService } from '../split-engine/split-engine.service.js';
import { newTransactionReference } from '../transactions/transactions.service.js';
import type {
  CreatePayinDto,
  PayinListQueryDto,
  PayinPreviewDto,
  PayinRunDetailDto,
  PayinRunDto,
  Fields,
} from './admin.dto.js';
import {
  notSplitText,
  payinEligibility,
  payinOverallStatus,
} from './payin-rules.js';

const RUN_INCLUDE = {
  user: { select: { id: true, firstName: true, lastName: true, email: true } },
  admin: { select: { id: true, firstName: true, lastName: true, email: true } },
  salaryPayment: {
    select: {
      amount: true,
      status: true,
      splitSkipReason: true,
      transaction: { select: { reference: true } },
      splitExecutions: {
        where: { trigger: 'AUTO' as const },
        select: { id: true, status: true },
      },
    },
  },
} satisfies Prisma.AdminPayinRunInclude;

type RunRow = Prisma.AdminPayinRunGetPayload<{ include: typeof RUN_INCLUDE }>;

/**
 * Admin test pay-ins (PRD FR-32). The pay-in is a real HePaid credit from the
 * organisation balance into the user's wallet, with a prefixed reference that
 * is also the Idempotency-Key. Nothing is booked here: salary intake (the
 * poller, the same path as a real salary) records the credit, links it to the
 * run and marks it as test money, and the automatic split runs on it as on
 * any salary. The run therefore never reports success before intake and the
 * split have confirmed it.
 *
 * Retries: a run is unique per (admin, Idempotency-Key) and keeps its HePaid
 * reference, so retrying after a timeout re-sends the same credit, which
 * HePaid deduplicates; money is never credited twice.
 */
@Injectable()
export class PayinsService {
  private readonly logger = new Logger(PayinsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly audit: AuditService,
    private readonly intake: SalaryIntakeService,
    private readonly engine: SplitEngineService,
    private readonly executions: ExecutionsService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  async preview(userId: string, amount?: number): Promise<PayinPreviewDto> {
    const user = await this.customer(userId);
    const eligibility = this.eligibility(user);
    const last = await this.prisma.salaryPayment.findFirst({
      where: { userId },
      orderBy: { receivedAt: 'desc' },
      select: { amount: true },
    });
    const base = amount !== undefined ? BigInt(amount) : (last?.amount ?? 0n);
    const [plan, cycleSplit] = await Promise.all([
      this.engine.preview(userId, 'LAST_SALARY', base),
      this.prisma.splitExecution.findFirst({
        where: { userId, trigger: 'AUTO', payCycle: payCycleOf(new Date()) },
        select: { id: true },
      }),
    ]);
    const notSplit = cycleSplit
      ? 'cycle_already_split'
      : plan.activeRules === 0
        ? 'no_active_rules'
        : null;
    const sa = user.salaryAccount;
    return {
      user: ref(user),
      eligibility,
      salaryAccount: sa
        ? {
            status: sa.status,
            bankName: sa.bankName,
            accountNumber: sa.accountNumber ? maskTail(sa.accountNumber) : null,
            accountName: sa.accountName,
            provisionedAt: sa.provisionedAt,
          }
        : null,
      amount: base,
      willSplit: notSplit === null,
      willNotSplitReason: notSplitText(notSplit),
      rules: plan.allocations.map((a) => ({
        ruleId: a.ruleId,
        ruleName: a.ruleName,
        destinationType: a.destination.type,
        destinationName: a.destination.name,
        method: a.method,
        fixedAmount: a.fixedAmount,
        percentageBps: a.percentageBps,
        priority: a.priority,
        requestedAmount: a.requestedAmount,
        amount: a.amount,
        outcome: a.outcome,
        skipReason: a.skipReason,
      })),
      expectedRemaining: plan.remaining,
    };
  }

  async create(
    adminId: string,
    idempotencyKey: string,
    dto: CreatePayinDto,
    meta: RequestMeta,
  ): Promise<PayinRunDetailDto> {
    const user = await this.customer(dto.userId);
    const eligibility = this.eligibility(user);
    if (!eligibility.eligible) {
      throw new AppException(
        ErrorCode.PAYIN_NOT_ELIGIBLE,
        eligibility.reasonText!,
        HttpStatus.UNPROCESSABLE_ENTITY,
        { reason: eligibility.reason },
      );
    }
    const account = user.salaryAccount!;
    const run = await this.findOrCreateRun(adminId, idempotencyKey, dto);

    if (run.status === 'SUBMITTING') {
      await this.submit(run, account.providerReference, adminId, meta);
    } else if (run.status === 'FAILED') {
      throw rejected(run);
    }

    // Pick the credit up now through the normal salary intake (the tick
    // would do the same within a minute); the split follows on the next tick.
    try {
      const fresh = await this.prisma.salaryAccount.findUniqueOrThrow({
        where: { id: account.id },
      });
      await this.intake.pollAccount(fresh);
    } catch (err) {
      this.logger.warn(
        { runId: run.id, err: (err as Error).message },
        'Immediate poll after pay-in failed; the next tick will pick the credit up',
      );
    }
    return this.detail(run.id);
  }

  async list(
    q: PayinListQueryDto,
  ): Promise<{ items: PayinRunDto[]; total: number }> {
    const where: Prisma.AdminPayinRunWhereInput = {
      ...(q.userId && { userId: q.userId }),
      ...(q.status && { status: q.status }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.adminPayinRun.findMany({
        where,
        include: RUN_INCLUDE,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: q.skip,
        take: q.limit,
      }),
      this.prisma.adminPayinRun.count({ where }),
    ]);
    return { items: rows.map(toRun), total };
  }

  async detail(id: string): Promise<PayinRunDetailDto> {
    const run = await this.prisma.adminPayinRun.findUnique({
      where: { id },
      include: RUN_INCLUDE,
    });
    if (!run) {
      throw new AppException(
        ErrorCode.NOT_FOUND,
        'Pay-in run not found.',
        HttpStatus.NOT_FOUND,
      );
    }
    const execution = run.salaryPayment?.splitExecutions[0] ?? null;
    return {
      ...toRun(run),
      salaryReference: run.salaryPayment?.transaction.reference ?? null,
      notSplitReason: notSplitText(run.salaryPayment?.splitSkipReason ?? null),
      split: execution
        ? await this.executions.detail(run.userId, execution.id)
        : null,
    };
  }

  // ---------------------------------------------------------------- helpers

  private async findOrCreateRun(
    adminId: string,
    idempotencyKey: string,
    dto: CreatePayinDto,
  ): Promise<AdminPayinRun> {
    const existing = await this.prisma.adminPayinRun.findUnique({
      where: { adminId_idempotencyKey: { adminId, idempotencyKey } },
    });
    if (existing) return this.sameRequest(existing, dto);
    const reference = `PI${newTransactionReference().slice(2)}`;
    try {
      return await this.prisma.adminPayinRun.create({
        data: {
          reference,
          adminId,
          userId: dto.userId,
          idempotencyKey,
          amount: BigInt(dto.amount),
          providerReference: `${this.config.get('HEPAID_REF_PREFIX')}payin_${reference}`,
        },
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        const raced = await this.prisma.adminPayinRun.findUniqueOrThrow({
          where: { adminId_idempotencyKey: { adminId, idempotencyKey } },
        });
        return this.sameRequest(raced, dto);
      }
      throw err;
    }
  }

  /** A key belongs to one request: the same user and amount. */
  private sameRequest(run: AdminPayinRun, dto: CreatePayinDto): AdminPayinRun {
    if (run.userId !== dto.userId || run.amount !== BigInt(dto.amount)) {
      throw new AppException(
        ErrorCode.IDEMPOTENCY_KEY_REUSED,
        'This Idempotency-Key was already used for a different pay-in.',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    return run;
  }

  private async submit(
    run: AdminPayinRun,
    walletReference: string,
    adminId: string,
    meta: RequestMeta,
  ): Promise<void> {
    try {
      const res = await this.provider.creditWallet({
        walletReference,
        reference: run.providerReference,
        amount: run.amount,
        narration: 'PaySplit test salary',
      });
      // Conditional: intake may already have confirmed it.
      await this.prisma.adminPayinRun.updateMany({
        where: { id: run.id, status: 'SUBMITTING' },
        data: {
          status: 'SUBMITTED',
          providerStatus: res.status,
          submittedAt: new Date(),
        },
      });
      await this.audit.record({
        action: AuditAction.ADMIN_PAYIN_CREATED,
        actorId: adminId,
        actorRole: 'ADMIN',
        targetType: 'user',
        targetId: run.userId,
        meta,
        metadata: {
          runId: run.id,
          reference: run.reference,
          amount: run.amount.toString(),
        },
      });
    } catch (err) {
      if (err instanceof ProviderRejectedError) {
        const failed = await this.prisma.adminPayinRun.update({
          where: { id: run.id },
          data: { status: 'FAILED', failureReason: err.code },
        });
        await this.audit.record({
          action: AuditAction.ADMIN_PAYIN_FAILED,
          actorId: adminId,
          actorRole: 'ADMIN',
          targetType: 'user',
          targetId: run.userId,
          meta,
          metadata: { runId: run.id, code: err.code },
        });
        throw rejected(failed);
      }
      // Unknown outcome (timeout, 5xx): the run stays SUBMITTING. Retrying
      // with the same Idempotency-Key re-sends the same credit reference.
      throw new AppException(
        ErrorCode.PROVIDER_UNAVAILABLE,
        'The payment provider did not answer. Retry with the same Idempotency-Key; the credit will not be made twice.',
        HttpStatus.SERVICE_UNAVAILABLE,
        { runId: run.id, reference: run.reference },
      );
    }
  }

  private async customer(userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, role: 'USER' },
      include: { salaryAccount: true },
    });
    if (!user) {
      throw new AppException(
        ErrorCode.NOT_FOUND,
        'User not found.',
        HttpStatus.NOT_FOUND,
      );
    }
    return user;
  }

  private eligibility(user: Awaited<ReturnType<PayinsService['customer']>>) {
    return payinEligibility({
      role: user.role,
      emailVerifiedAt: user.emailVerifiedAt,
      kycStatus: user.kycStatus,
      tier: user.tier,
      salaryAccountStatus: user.salaryAccount?.status ?? null,
    });
  }
}

function ref(u: {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
}) {
  return { id: u.id, name: `${u.firstName} ${u.lastName}`, email: u.email };
}

function toRun(r: RunRow): Fields<PayinRunDto> {
  const p = r.salaryPayment;
  return {
    id: r.id,
    reference: r.reference,
    user: ref(r.user),
    admin: ref(r.admin),
    amountSubmitted: r.amount,
    amountConfirmed: p?.amount ?? null,
    status: r.status,
    overallStatus: payinOverallStatus({
      status: r.status,
      payment: p ? { status: p.status } : null,
      execution: p?.splitExecutions[0] ?? null,
    }),
    providerReference: r.providerReference,
    failureReason: r.failureReason,
    createdAt: r.createdAt,
    confirmedAt: r.confirmedAt,
  };
}

function rejected(run: AdminPayinRun): AppException {
  return new AppException(
    ErrorCode.PAYIN_REJECTED,
    `The payment provider refused the credit (${run.failureReason ?? 'unknown'}).`,
    HttpStatus.UNPROCESSABLE_ENTITY,
    { runId: run.id, reference: run.reference },
  );
}
