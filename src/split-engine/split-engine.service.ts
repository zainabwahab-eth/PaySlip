import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type {
  Beneficiary,
  SalaryPayment,
  SplitRule,
  Wallet,
} from '../generated/prisma/client.js';
import type {
  SkipReason,
  SplitRuleStatus,
  SplitTrigger,
} from '../generated/prisma/enums.js';
import { AuditAction, AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/errors/app.exception.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import { formatNaira, startOfLagosDay } from '../common/money.js';
import type { RequestMeta } from '../common/request-meta.js';
import { AppConfigService } from '../config/app-config.service.js';
import { JobsService, JobType } from '../jobs/jobs.service.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WALLET_PARTY } from '../wallets/wallets.service.js';
import { BENEFICIARY_PARTY } from '../beneficiaries/beneficiaries.service.js';
import {
  newTransactionReference,
  TransactionsService,
} from '../transactions/transactions.service.js';
import { ExecutionsService } from './executions.service.js';
import {
  calculateSplit,
  type PlannedAllocation,
  type SplitContext,
  type SplitPlan,
  type SplitRuleInput,
} from './split-calculator.js';
import type {
  PreviewBasis,
  SplitExecutionDetailDto,
  SalaryPartitionDto,
  SplitPreviewDto,
} from './split.dto.js';

type Tx = Prisma.TransactionClient;
type RuleRow = SplitRule & {
  wallet: Wallet | null;
  beneficiary: Beneficiary | null;
};
interface LoadedRule {
  rule: RuleRow;
  input: SplitRuleInput;
  destinationName: string;
}

/** Transfers that count towards today's outgoing limit. */
const COUNTED_TRANSFER_STATUSES = ['QUEUED', 'SUBMITTED', 'SUCCEEDED'] as const;
const TX_OPTIONS = { maxWait: 10_000, timeout: 60_000 };
const NARRATION_MAX = 100;

export interface ExecutionOutcome {
  executionId: string;
  transferIds: string[];
  becameFinal: boolean;
}

export type AutoRunResult =
  | { ran: true; executionId: string }
  | {
      ran: false;
      reason:
        | 'already_split'
        | 'cycle_already_split'
        | 'no_active_rules'
        | 'nothing_available';
    };

type NoRun = Extract<AutoRunResult, { ran: false }>;

/** Transfer reference at HePaid; also its Idempotency-Key. Deterministic per instruction. */
export function transferReference(
  prefix: string,
  executionReference: string,
  ruleId: string,
): string {
  return `${prefix}trf_${executionReference}_${ruleId}`;
}

/** HePaid narrations: at most 100 characters; keep to plain characters. */
export function transferNarration(
  beneficiaryNarration: string | null,
  ruleName: string,
): string {
  const raw = beneficiaryNarration?.trim() || `PaySplit ${ruleName}`;
  return (
    raw
      .replace(/[^A-Za-z0-9 .,'&()/-]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, NARRATION_MAX) || 'PaySplit'
  );
}

/**
 * Runs the user's active rules (PROJECT.md §7). One database transaction per
 * run, holding a lock on the user's USER_SALARY ledger account for the whole
 * run, so an automatic split and a Run Now can never overlap. Wallet
 * allocations settle at once; beneficiary allocations reserve the amount and
 * the estimated fee in USER_PAYOUT_PENDING and queue a transfer job in the
 * same transaction (sent after commit).
 */
@Injectable()
export class SplitEngineService {
  private readonly logger = new Logger(SplitEngineService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly transactions: TransactionsService,
    private readonly jobs: JobsService,
    private readonly executions: ExecutionsService,
    private readonly audit: AuditService,
    private readonly config: AppConfigService,
  ) {}

  // ---------------------------------------------------------------- automatic

  /**
   * The automatic split for a confirmed salary. Safe to call any number of
   * times: at most one AUTO execution per payment and per pay cycle (checked
   * under the salary lock, backed by partial unique indexes).
   */
  async runAuto(salaryPaymentId: string): Promise<AutoRunResult> {
    const payment = await this.prisma.salaryPayment.findUniqueOrThrow({
      where: { id: salaryPaymentId },
    });
    let outcome: ExecutionOutcome | NoRun;
    try {
      outcome = await this.prisma.$transaction(
        (tx) => this.autoInTx(tx, payment),
        TX_OPTIONS,
      );
    } catch (err) {
      // Lost a race with another run for the same payment or pay cycle
      // (partial unique indexes); anything else is a real error.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        const raced = await this.prisma.splitExecution.findFirst({
          where: {
            trigger: 'AUTO',
            OR: [
              { salaryPaymentId: payment.id },
              { userId: payment.userId, payCycle: payment.payCycle },
            ],
          },
        });
        if (raced) return { ran: false, reason: 'already_split' };
      }
      throw err;
    }
    if ('ran' in outcome) {
      this.logger.log(
        { salaryPaymentId, reason: outcome.reason },
        'No automatic split',
      );
      return outcome;
    }
    await this.afterCommit(outcome);
    return { ran: true, executionId: outcome.executionId };
  }

  private async autoInTx(
    tx: Tx,
    payment: SalaryPayment,
  ): Promise<ExecutionOutcome | NoRun> {
    const salaryBalance = await this.lockSalary(tx, payment.userId);
    const existing = await tx.splitExecution.findFirst({
      where: {
        trigger: 'AUTO',
        OR: [
          { salaryPaymentId: payment.id },
          { userId: payment.userId, payCycle: payment.payCycle },
        ],
      },
      select: { salaryPaymentId: true },
    });
    if (existing)
      return {
        ran: false,
        reason:
          existing.salaryPaymentId === payment.id
            ? 'already_split'
            : 'cycle_already_split',
      };
    const rules = await this.loadRules(tx, payment.userId, true);
    if (!rules.length) return { ran: false, reason: 'no_active_rules' };
    // The split works on this salary only; older unallocated money stays put.
    const available =
      payment.amount < salaryBalance ? payment.amount : salaryBalance;
    if (available <= 0n) return { ran: false, reason: 'nothing_available' };

    return this.execute(tx, {
      userId: payment.userId,
      trigger: 'AUTO',
      payment,
      base: payment.amount,
      available,
      rules,
    });
  }

  // ---------------------------------------------------------------- manual

  /** Run Now: active rules on the currently unallocated salary (base = that amount). */
  async runManual(
    userId: string,
    meta: RequestMeta,
  ): Promise<SplitExecutionDetailDto> {
    const outcome = await this.prisma.$transaction(async (tx) => {
      const salaryBalance = await this.lockSalary(tx, userId);
      const rules = await this.loadRules(tx, userId, true);
      if (!rules.length)
        throw new AppException(
          ErrorCode.NO_ACTIVE_RULES,
          'You have no active split rules. Activate a rule first.',
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      if (salaryBalance <= 0n)
        throw new AppException(
          ErrorCode.NOTHING_TO_SPLIT,
          'There is no unallocated salary to split.',
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      return this.execute(tx, {
        userId,
        trigger: 'MANUAL',
        payment: null,
        base: salaryBalance,
        available: salaryBalance,
        rules,
        meta,
      });
    }, TX_OPTIONS);
    await this.afterCommit(outcome);
    return this.executions.detail(userId, outcome.executionId);
  }

  // ---------------------------------------------------------------- preview

  /**
   * The Salary Partition (home donut, Split Rules summary): what the active
   * rules take from a month's salary. The baseline is the declared monthly
   * salary, else the last salary received. Same calculation as a real split
   * (priority order, percentages rounded down, a rule that does not fit is
   * skipped), so the plan never promises more than a split would do.
   */
  async partition(userId: string): Promise<SalaryPartitionDto> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { monthlySalaryAmount: true },
    });
    const last = user.monthlySalaryAmount
      ? null
      : await this.prisma.salaryPayment.findFirst({
          where: { userId },
          select: { id: true },
        });
    const basis = user.monthlySalaryAmount
      ? ('DECLARED_SALARY' as const)
      : last
        ? ('LAST_SALARY' as const)
        : null;
    const p = await this.preview(
      userId,
      basis ?? 'DECLARED_SALARY',
      basis ? undefined : 0n,
    );
    const baseline = p.baseAmount;
    const pct = (part: bigint) =>
      baseline > 0n ? Number((part * 100n) / baseline) : 0;
    const percentAllocated = pct(p.totalAllocated);
    return {
      basis,
      baseline,
      toWallets: p.totalToWallets,
      toBeneficiaries: p.totalToBeneficiaries,
      estimatedFees: p.totalFees,
      totalAllocated: p.totalAllocated,
      remainder: p.remaining,
      percentAllocated,
      percentLeft: baseline > 0n ? 100 - percentAllocated : 0,
      activeRules: p.activeRules,
      rules: p.allocations.map((a) => ({
        ruleId: a.ruleId,
        ruleName: a.ruleName,
        destinationType: a.destination.type,
        destinationName: a.destination.name,
        method: a.method,
        fixedAmount: a.fixedAmount,
        percentageBps: a.percentageBps,
        amount: a.amount,
        percent: pct(a.amount),
        skipReason: a.skipReason,
      })),
    };
  }

  /**
   * `amount` overrides the basis (the admin pay-in preview: what a salary of
   * that size would do, with the same calculation as a real split).
   */
  async preview(
    userId: string,
    basis: PreviewBasis = 'UNALLOCATED',
    override?: bigint,
    includeDrafts = false,
  ): Promise<SplitPreviewDto> {
    const [user, rules, salaryAccount, lastSalary] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { tier: true, monthlySalaryAmount: true },
      }),
      this.loadRules(
        this.prisma,
        userId,
        false,
        includeDrafts ? ['ACTIVE', 'DRAFT'] : ['ACTIVE'],
      ),
      this.prisma.ledgerAccount.findUnique({
        where: { code: `user:${userId}:salary` },
        select: { balance: true },
      }),
      this.prisma.salaryPayment.findFirst({
        where: { userId },
        orderBy: { receivedAt: 'desc' },
        select: { amount: true },
      }),
    ]);
    const unallocated = salaryAccount?.balance ?? 0n;
    const amount =
      override ??
      (basis === 'LAST_SALARY'
        ? (lastSalary?.amount ?? 0n)
        : basis === 'DECLARED_SALARY'
          ? (user.monthlySalaryAmount ?? 0n)
          : unallocated);
    // A plan that includes drafts shows what the rules will do once the user
    // is verified, so beneficiary rules are not skipped for the tier.
    const ctx = await this.context(
      this.prisma,
      userId,
      includeDrafts ? 'TIER_2' : user.tier,
      amount,
      amount,
    );
    const plan = calculateSplit(
      rules.map((r) => r.input),
      ctx,
    );
    const byId = new Map(rules.map((r) => [r.rule.id, r]));
    const runNowBlocker =
      user.tier !== 'TIER_2'
        ? 'kyc_required'
        : !rules.length
          ? 'no_active_rules'
          : unallocated <= 0n
            ? 'nothing_to_split'
            : null;

    return {
      basis,
      currency: 'NGN',
      baseAmount: amount,
      availableAmount: amount,
      totalToWallets: plan.totalToWallets,
      totalToBeneficiaries: plan.totalToBeneficiaries,
      totalFees: plan.totalFees,
      totalAllocated:
        plan.totalToWallets + plan.totalToBeneficiaries + plan.totalFees,
      remaining: plan.remaining,
      activeRules: rules.length,
      canRunNow: runNowBlocker === null,
      runNowBlocker,
      allocations: plan.allocations.map((a) => {
        const { rule, destinationName } = byId.get(a.ruleId)!;
        return {
          ruleId: rule.id,
          ruleName: rule.name,
          ruleStatus: rule.status,
          destination: {
            type: rule.destinationType,
            id: (rule.walletId ?? rule.beneficiaryId)!,
            name: destinationName,
          },
          method: rule.method,
          fixedAmount: rule.fixedAmount,
          percentageBps: rule.percentageBps,
          priority: rule.priority,
          requestedAmount: a.requested,
          amount: a.amount,
          fee: a.fee,
          availableBefore: a.availableBefore,
          outcome: a.outcome === 'ALLOCATE' ? 'WILL_ALLOCATE' : 'WILL_SKIP',
          skipReason: a.skipReason,
        };
      }),
    };
  }

  // ---------------------------------------------------------------- execution

  private async execute(
    tx: Tx,
    run: {
      userId: string;
      trigger: SplitTrigger;
      payment: SalaryPayment | null;
      base: bigint;
      available: bigint;
      rules: LoadedRule[];
      meta?: RequestMeta;
    },
  ): Promise<ExecutionOutcome> {
    const user = await tx.user.findUniqueOrThrow({
      where: { id: run.userId },
      select: { tier: true, salaryAccount: true },
    });
    const ctx = await this.context(
      tx,
      run.userId,
      user.tier,
      run.base,
      run.available,
    );
    // Transfers leave from the user's HePaid wallet; without an active one none can be sent.
    const wallet = user.salaryAccount;
    if (!wallet || wallet.status !== 'ACTIVE') ctx.canTransfer = false;
    const plan = calculateSplit(
      run.rules.map((r) => r.input),
      ctx,
    );

    const reference = `SE${newTransactionReference().slice(2)}`;
    const execution = await tx.splitExecution.create({
      data: {
        reference,
        userId: run.userId,
        trigger: run.trigger,
        salaryPaymentId: run.payment?.id,
        payCycle: run.trigger === 'AUTO' ? run.payment?.payCycle : null,
        baseAmount: run.base,
        availableAmount: run.available,
        totalToWallets: plan.totalToWallets,
        totalToBeneficiaries: plan.totalToBeneficiaries,
        totalFees: plan.totalFees,
        remainingAmount: plan.remaining,
      },
    });

    const [salary, payout] = await Promise.all([
      this.ledger.userSalary(tx, run.userId),
      this.ledger.userPayoutPending(tx, run.userId),
    ]);
    const byId = new Map(run.rules.map((r) => [r.rule.id, r]));
    const transferIds: string[] = [];
    const prefix = this.config.get('HEPAID_REF_PREFIX');

    for (const [position, a] of plan.allocations.entries()) {
      const { rule, destinationName } = byId.get(a.ruleId)!;
      const snapshot = {
        executionId: execution.id,
        position,
        ruleId: rule.id,
        ruleName: rule.name,
        destinationType: rule.destinationType,
        walletId: rule.walletId,
        beneficiaryId: rule.beneficiaryId,
        destinationName,
        method: rule.method,
        fixedAmount: rule.fixedAmount,
        percentageBps: rule.percentageBps,
        priority: rule.priority,
        requestedAmount: a.requested,
        availableBefore: a.availableBefore,
      };

      if (a.outcome === 'SKIP') {
        await tx.splitAllocation.create({
          data: {
            ...snapshot,
            status: 'SKIPPED',
            skipReason: a.skipReason,
            reasonDetail: this.skipText(a, rule, ctx),
          },
        });
        continue;
      }

      if (rule.destinationType === 'WALLET') {
        const walletAccount = await this.ledger.userWallet(
          tx,
          run.userId,
          rule.walletId!,
        );
        const txn = await this.transactions.create(tx, {
          userId: run.userId,
          type: 'WALLET_ALLOCATION',
          status: 'SUCCESSFUL',
          amount: a.amount,
          description: `Split to ${destinationName}`,
          sourceType: 'SALARY_ACCOUNT',
          sourceId: wallet?.id,
          destinationType: WALLET_PARTY,
          destinationId: rule.walletId,
          completedAt: new Date(),
        });
        await this.ledger.post(tx, {
          kind: 'WALLET_ALLOCATION',
          transactionId: txn.id,
          description: `Split ${reference} to wallet`,
          entries: [
            { accountId: salary.id, amount: -a.amount },
            { accountId: walletAccount.id, amount: a.amount },
          ],
        });
        await tx.splitAllocation.create({
          data: {
            ...snapshot,
            status: 'SUCCESSFUL',
            allocatedAmount: a.amount,
            transactionId: txn.id,
          },
        });
        continue;
      }

      // Beneficiary: reserve amount + estimated fee, queue the transfer.
      const b = rule.beneficiary!;
      const txn = await this.transactions.create(tx, {
        userId: run.userId,
        type: 'BENEFICIARY_TRANSFER',
        status: 'PENDING',
        amount: a.amount,
        fee: a.fee,
        description: `Transfer to ${b.name}`,
        sourceType: 'SALARY_ACCOUNT',
        sourceId: wallet!.id,
        destinationType: BENEFICIARY_PARTY,
        destinationId: b.id,
      });
      await this.ledger.post(tx, {
        kind: 'TRANSFER_RESERVE',
        transactionId: txn.id,
        description: `Split ${reference} transfer reserved`,
        entries: [
          { accountId: salary.id, amount: -(a.amount + a.fee) },
          { accountId: payout.id, amount: a.amount + a.fee },
        ],
      });
      const allocation = await tx.splitAllocation.create({
        data: {
          ...snapshot,
          status: 'PENDING',
          allocatedAmount: a.amount,
          transactionId: txn.id,
        },
      });
      const transfer = await tx.transfer.create({
        data: {
          userId: run.userId,
          allocationId: allocation.id,
          beneficiaryId: b.id,
          reference: transferReference(prefix, reference, rule.id),
          sourceWalletReference: wallet!.providerReference,
          amount: a.amount,
          feeReserved: a.fee,
          bankCode: b.bankCode,
          bankName: b.bankName,
          accountNumberEncrypted: b.accountNumberEncrypted,
          accountNumberMasked: b.accountNumberMasked,
          accountName: b.accountName,
          narration: transferNarration(b.narration, rule.name),
          transactionId: txn.id,
        },
      });
      await this.jobs.enqueue(
        JobType.EXECUTE_TRANSFER,
        { transferId: transfer.id },
        { uniqueKey: `transfer:${transfer.id}`, maxAttempts: 8 },
        tx,
      );
      await this.audit.record(
        {
          action: AuditAction.TRANSFER_CREATED,
          actorId: run.trigger === 'MANUAL' ? run.userId : null,
          actorRole: run.trigger === 'MANUAL' ? 'USER' : 'SYSTEM',
          targetType: 'transfer',
          targetId: transfer.id,
          metadata: {
            executionId: execution.id,
            ruleId: rule.id,
            beneficiaryId: b.id,
            amount: a.amount.toString(),
            reference: transfer.reference,
          },
        },
        tx,
      );
      transferIds.push(transfer.id);
    }

    const { becameFinal } = await this.executions.recompute(tx, execution.id);
    await this.audit.record(
      {
        action:
          run.trigger === 'MANUAL'
            ? AuditAction.SPLIT_RUN_NOW
            : AuditAction.SPLIT_EXECUTED,
        actorId: run.trigger === 'MANUAL' ? run.userId : null,
        actorRole: run.trigger === 'MANUAL' ? 'USER' : 'SYSTEM',
        targetType: 'split_execution',
        targetId: execution.id,
        meta: run.meta,
        metadata: {
          trigger: run.trigger,
          salaryPaymentId: run.payment?.id ?? null,
          available: run.available.toString(),
          allocations: plan.allocations.length,
          remaining: plan.remaining.toString(),
        },
      },
      tx,
    );
    this.logSummary(execution.id, run.trigger, plan);
    return { executionId: execution.id, transferIds, becameFinal };
  }

  /** Sends queued transfers right away (best effort; the tick retries) and the summary when final. */
  private async afterCommit(outcome: ExecutionOutcome): Promise<void> {
    for (const id of outcome.transferIds) {
      await this.jobs
        .runNow(`transfer:${id}`)
        .catch((err: unknown) =>
          this.logger.warn(
            { transferId: id, err: (err as Error).message },
            'Inline transfer job failed',
          ),
        );
    }
    if (outcome.becameFinal)
      await this.executions.sendSummary(outcome.executionId);
  }

  // ---------------------------------------------------------------- helpers

  /** Locks the user's USER_SALARY account for the rest of the transaction and returns its balance. */
  private async lockSalary(tx: Tx, userId: string): Promise<bigint> {
    const account = await this.ledger.userSalary(tx, userId);
    const [row] = await tx.$queryRaw<{ balance: bigint }[]>`
      SELECT balance FROM "LedgerAccount" WHERE id = ${account.id}::uuid FOR UPDATE`;
    return BigInt(row.balance);
  }

  /**
   * Active rules in run order. With `lock`, the destinations are locked first
   * (wallet ledger accounts, beneficiary rows: the same locks archive and
   * delete take) and re-read, so a wallet archived or a beneficiary removed a
   * moment ago is skipped rather than paid.
   */
  private async loadRules(
    db: Tx,
    userId: string,
    lock: boolean,
    statuses: SplitRuleStatus[] = ['ACTIVE'],
  ): Promise<LoadedRule[]> {
    const rules = await db.splitRule.findMany({
      where: { userId, status: { in: statuses }, deletedAt: null },
      include: { wallet: true, beneficiary: true },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    let removedWallets = new Set<string>();
    let removedBeneficiaries = new Set<string>();
    const walletIds = rules.flatMap((r) => (r.walletId ? [r.walletId] : []));
    const beneficiaryIds = rules.flatMap((r) =>
      r.beneficiaryId ? [r.beneficiaryId] : [],
    );

    if (lock && walletIds.length) {
      await db.$queryRaw`
        SELECT id FROM "LedgerAccount"
        WHERE "walletId" IN (${Prisma.join(walletIds.map((id) => Prisma.sql`${id}::uuid`))})
        ORDER BY id FOR UPDATE`;
      const fresh = await db.wallet.findMany({
        where: { id: { in: walletIds } },
        select: { id: true, status: true },
      });
      removedWallets = new Set(
        fresh.filter((w) => w.status !== 'ACTIVE').map((w) => w.id),
      );
    }
    if (lock && beneficiaryIds.length) {
      const fresh = await db.$queryRaw<
        { id: string; deletedAt: Date | null }[]
      >`
        SELECT id, "deletedAt" FROM "Beneficiary"
        WHERE id IN (${Prisma.join(beneficiaryIds.map((id) => Prisma.sql`${id}::uuid`))})
        ORDER BY id FOR UPDATE`;
      removedBeneficiaries = new Set(
        fresh.filter((b) => b.deletedAt).map((b) => b.id),
      );
    }

    return rules.map((rule) => {
      const available =
        rule.destinationType === 'WALLET'
          ? rule.wallet?.status === 'ACTIVE' &&
            !removedWallets.has(rule.walletId!)
          : !!rule.beneficiary &&
            !rule.beneficiary.deletedAt &&
            !removedBeneficiaries.has(rule.beneficiaryId!);
      return {
        rule,
        destinationName:
          rule.wallet?.name ?? rule.beneficiary?.name ?? 'Removed destination',
        input: {
          id: rule.id,
          priority: rule.priority,
          createdAt: rule.createdAt,
          destinationType: rule.destinationType,
          method: rule.method,
          fixedAmount: rule.fixedAmount,
          percentageBps: rule.percentageBps,
          destinationAvailable: available,
        },
      };
    });
  }

  private async context(
    db: Tx,
    userId: string,
    tier: string,
    base: bigint,
    available: bigint,
  ): Promise<SplitContext> {
    const dailyLimit = this.config.get('TRANSFER_DAILY_LIMIT_KOBO');
    const used = await db.transfer.aggregate({
      where: {
        userId,
        status: { in: [...COUNTED_TRANSFER_STATUSES] },
        createdAt: { gte: startOfLagosDay(new Date()) },
      },
      _sum: { amount: true },
    });
    const usedToday = used._sum.amount ?? 0n;
    return {
      baseKobo: base,
      availableKobo: available,
      transferFeeKobo: this.config.get('TRANSFER_FEE_ESTIMATE_KOBO'),
      canTransfer: tier === 'TIER_2',
      singleTransferLimitKobo: this.config.get('TRANSFER_SINGLE_LIMIT_KOBO'),
      dailyRemainingKobo: usedToday >= dailyLimit ? 0n : dailyLimit - usedToday,
    };
  }

  private skipText(
    a: PlannedAllocation,
    rule: RuleRow,
    ctx: SplitContext,
  ): string {
    const reason = a.skipReason as SkipReason;
    switch (reason) {
      case 'INSUFFICIENT_FUNDS': {
        const fee =
          rule.destinationType === 'BENEFICIARY' && ctx.transferFeeKobo > 0n
            ? ` (plus an estimated ${formatNaira(ctx.transferFeeKobo)} fee)`
            : '';
        return `Needed ${formatNaira(a.requested)}${fee}; only ${formatNaira(a.availableBefore)} was available. Rules are never paid in part.`;
      }
      case 'INELIGIBLE':
        return 'Transfers to beneficiaries need completed identity verification (TIER_2) and an active salary account.';
      case 'LIMIT_EXCEEDED':
        return a.requested > ctx.singleTransferLimitKobo
          ? `Over the single transfer limit of ${formatNaira(ctx.singleTransferLimitKobo)}.`
          : `Over today's remaining transfer limit.`;
      case 'DESTINATION_REMOVED':
        return rule.destinationType === 'WALLET'
          ? 'The wallet was archived.'
          : 'The beneficiary was removed.';
      case 'ZERO_AMOUNT':
        return 'The percentage of this amount rounds down to ₦0.00.';
    }
  }

  private logSummary(
    executionId: string,
    trigger: SplitTrigger,
    plan: SplitPlan,
  ): void {
    this.logger.log(
      {
        executionId,
        trigger,
        allocations: plan.allocations.length,
        skipped: plan.allocations.filter((a) => a.outcome === 'SKIP').length,
      },
      'Split executed',
    );
  }
}
