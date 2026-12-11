import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Prisma, Transfer } from '../generated/prisma/client.js';
import { AuditAction, AuditService } from '../audit/audit.service.js';
import { FieldEncryptionService } from '../common/crypto/field-encryption.js';
import { formatNaira } from '../common/money.js';
import { LedgerService } from '../ledger/ledger.service.js';
import {
  NotificationsService,
  NotificationType,
} from '../notifications/notifications.service.js';
import {
  transferFailedEmail,
  transferReceiptEmail,
  transferReversedEmail,
} from '../notifications/templates.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PAYMENT_PROVIDER } from '../providers/payment-provider.js';
import type {
  PaymentProvider,
  ProviderTransfer,
} from '../providers/payment-provider.js';
import {
  ProviderRejectedError,
  ProviderUnavailableError,
} from '../providers/provider.error.js';
import { ExecutionsService } from '../split-engine/executions.service.js';
import { TransactionsService } from '../transactions/transactions.service.js';

type Tx = Prisma.TransactionClient;

/** Re-check a submitted transfer at most this often (the HePaid rate limit is shared). */
const RECHECK_AFTER_MS = 20_000;
/** A queued transfer with no live job for this long is picked up by the reconciler. */
const STUCK_QUEUED_MS = 2 * 60_000;
const BATCH = 25;
const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 };

/** Provider codes that mean "a transfer with this reference already exists": read it instead. */
const EXISTS_CODES = new Set(['duplicate_reference']);

/** What to tell the user after commit. */
type Followup =
  | { kind: 'failed'; transferId: string; reason: string }
  | { kind: 'reversed'; transferId: string }
  | { kind: 'receipt'; transferId: string }
  | { kind: 'summary'; executionId: string };

const FAILURE_TEXT: Record<string, string> = {
  insufficient_balance:
    'your salary account at the bank did not hold enough to cover it',
  validation_failed:
    'the bank refused the transfer details (amounts must be at least ₦1)',
  wallet_not_active: 'your salary account is not active',
  wallet_not_found: 'your salary account could not be found',
  wallet_controlled_by_person:
    'your salary account is controlled in another app',
  kyc_required: 'identity verification is no longer complete',
};

export function failureText(code: string): string {
  return FAILURE_TEXT[code] ?? 'the bank could not complete it';
}

/** A stored failure reason in plain words: a known code, the provider's own message, or a generic line. */
export function describeFailure(reason: string): string {
  if (FAILURE_TEXT[reason]) return FAILURE_TEXT[reason];
  return /^[a-z_]+$/.test(reason) ? 'the bank could not complete it' : reason;
}

/**
 * Outgoing transfers (PROJECT.md §6.4, §8):
 * - `execute` sends a queued transfer with its deterministic reference as the
 *   Idempotency-Key, recording every call as a TransferAttempt. A timeout or
 *   5xx marks the outcome uncertain; the next attempt GETs the transfer
 *   before creating anything, and never uses a new reference.
 * - `reconcile` reads the provider's status and applies it. The poller, the
 *   reconciler job and webhooks all end up here, and each change is a
 *   conditional status move under a row lock, so applying the same outcome
 *   twice does nothing.
 * Ledger: settle = USER_PAYOUT_PENDING → PROVIDER_CLEARING (amount, and the
 * fee as a separate FEE transaction), fail = everything reserved back to
 * USER_SALARY, reverse = a new posting returning the amount (fee kept).
 */
@Injectable()
export class TransfersService {
  private readonly logger = new Logger(TransfersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly transactions: TransactionsService,
    private readonly executions: ExecutionsService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly crypto: FieldEncryptionService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  // ---------------------------------------------------------------- send

  async execute(transferId: string): Promise<void> {
    const t = await this.prisma.transfer.findUniqueOrThrow({
      where: { id: transferId },
      include: { user: { select: { tier: true } } },
    });
    if (t.status !== 'QUEUED') return;

    // A previous create may have reached HePaid: look before sending again.
    if (t.outcomeUncertain) {
      const remote = await this.readRemote(t);
      if (remote) return this.apply(t.id, remote);
    }

    if (t.user.tier !== 'TIER_2') {
      return this.applyRejection(t.id, 'kyc_required');
    }

    let remote: ProviderTransfer;
    try {
      remote = await this.provider.createTransfer({
        reference: t.reference,
        amount: t.amount,
        recipient: {
          bankCode: t.bankCode,
          bankName: t.bankName,
          accountNumber: this.crypto.decrypt(t.accountNumberEncrypted),
          accountName: t.accountName,
        },
        narration: t.narration,
        sourceWallet: t.sourceWalletReference,
      });
    } catch (err) {
      if (err instanceof ProviderRejectedError) {
        await this.attempt(t.id, 'CREATE', 'REJECTED', {
          httpStatus: err.status,
          errorCode: err.code,
        });
        if (EXISTS_CODES.has(err.code)) {
          const existing = await this.readRemote(t);
          if (existing) return this.apply(t.id, existing);
        }
        return this.applyRejection(t.id, err.code);
      }
      if (err instanceof ProviderUnavailableError) {
        await this.attempt(t.id, 'CREATE', 'UNCERTAIN', {
          httpStatus: err.status ?? null,
        });
        await this.prisma.transfer.update({
          where: { id: t.id },
          data: { outcomeUncertain: true },
        });
      }
      throw err; // the job runner retries with backoff
    }
    await this.attempt(t.id, 'CREATE', 'ACCEPTED', {
      httpStatus: 200,
      providerStatus: remote.status,
    });
    await this.apply(t.id, remote);
  }

  // ---------------------------------------------------------------- reconcile

  /** Reads the transfer at the provider and applies what it says. */
  async reconcile(transferId: string): Promise<void> {
    const t = await this.prisma.transfer.findUniqueOrThrow({
      where: { id: transferId },
    });
    if (t.status === 'FAILED' || t.status === 'REVERSED') return;
    if (t.status === 'QUEUED' && !t.outcomeUncertain) return; // not sent yet
    const remote = await this.readRemote(t);
    if (!remote) {
      if (t.status === 'SUBMITTED')
        this.logger.error(
          { transferId },
          'Submitted transfer not found at the provider',
        );
      await this.prisma.transfer.update({
        where: { id: t.id },
        data: { lastCheckedAt: new Date() },
      });
      return;
    }
    await this.apply(t.id, remote);
  }

  async reconcileByReference(reference: string): Promise<boolean> {
    const t = await this.prisma.transfer.findUnique({
      where: { reference },
      select: { id: true },
    });
    if (!t) return false;
    await this.reconcile(t.id);
    return true;
  }

  /**
   * The recurring reconciler: re-reads submitted transfers, and sends queued
   * ones whose job gave up or never ran.
   */
  async reconcilePending(): Promise<{ checked: number; resent: number }> {
    const now = Date.now();
    const submitted = await this.prisma.transfer.findMany({
      where: {
        status: 'SUBMITTED',
        OR: [
          { lastCheckedAt: null },
          { lastCheckedAt: { lt: new Date(now - RECHECK_AFTER_MS) } },
        ],
      },
      orderBy: { lastCheckedAt: { sort: 'asc', nulls: 'first' } },
      take: BATCH,
      select: { id: true },
    });
    let failures = 0;
    for (const t of submitted) {
      try {
        await this.reconcile(t.id);
      } catch (err) {
        failures++;
        this.logger.warn(
          { transferId: t.id, err: (err as Error).message },
          'Transfer reconcile failed',
        );
      }
    }

    const queued = await this.prisma.transfer.findMany({
      where: {
        status: 'QUEUED',
        createdAt: { lt: new Date(now - STUCK_QUEUED_MS) },
      },
      take: BATCH,
      select: { id: true },
    });
    let resent = 0;
    for (const t of queued) {
      const live = await this.prisma.job.count({
        where: {
          uniqueKey: `transfer:${t.id}`,
          status: { in: ['PENDING', 'RUNNING'] },
        },
      });
      if (live) continue;
      try {
        await this.execute(t.id);
        resent++;
      } catch (err) {
        failures++;
        this.logger.warn(
          { transferId: t.id, err: (err as Error).message },
          'Queued transfer resend failed',
        );
      }
    }
    if (failures && failures === submitted.length + queued.length)
      throw new Error('Every transfer reconciliation failed');
    return { checked: submitted.length, resent };
  }

  // ---------------------------------------------------------------- apply

  /** Applies a provider answer. Idempotent: each move is conditional on the current status. */
  private async apply(
    transferId: string,
    remote: ProviderTransfer,
  ): Promise<void> {
    const followups = await this.prisma.$transaction(async (tx) => {
      const t = await this.lock(tx, transferId);
      const out: Followup[] = [];
      let status = t.status;

      if (status === 'QUEUED') {
        await this.markSubmitted(tx, t, remote);
        status = 'SUBMITTED';
      }
      await tx.transfer.update({
        where: { id: t.id },
        data: {
          providerStatus: remote.status,
          lastCheckedAt: new Date(),
          ...(remote.failureReason && { failureReason: remote.failureReason }),
        },
      });
      const fresh = await tx.transfer.findUniqueOrThrow({
        where: { id: t.id },
      });

      switch (remote.status) {
        case 'PENDING':
        case 'PROCESSING':
          break;
        case 'SUCCEEDED':
          if (status === 'SUBMITTED') {
            await this.settle(tx, fresh, remote);
            out.push({ kind: 'receipt', transferId: t.id });
          }
          break;
        case 'FAILED':
          if (status === 'SUBMITTED') {
            const reason = remote.failureReason ?? 'failed_at_bank';
            await this.fail(tx, fresh, reason);
            out.push({ kind: 'failed', transferId: t.id, reason });
          } else if (status === 'SUCCEEDED') {
            this.logger.error(
              { transferId },
              'Provider reports FAILED after SUCCEEDED; left for reconciliation review',
            );
          }
          break;
        case 'REVERSED':
          if (status === 'SUBMITTED') {
            await this.settle(tx, fresh, remote);
            status = 'SUCCEEDED';
          }
          if (status === 'SUCCEEDED') {
            await this.reverse(tx, fresh);
            out.push({ kind: 'reversed', transferId: t.id });
          }
          break;
      }
      const allocation = await tx.splitAllocation.findUniqueOrThrow({
        where: { id: t.allocationId },
        select: { executionId: true },
      });
      const { becameFinal } = await this.executions.recompute(
        tx,
        allocation.executionId,
      );
      if (becameFinal)
        out.push({ kind: 'summary', executionId: allocation.executionId });
      return out;
    }, TX_OPTIONS);
    await this.runFollowups(followups);
  }

  /** A definite refusal before anything was sent: release everything reserved. */
  private async applyRejection(
    transferId: string,
    code: string,
  ): Promise<void> {
    const followups = await this.prisma.$transaction(async (tx) => {
      const t = await this.lock(tx, transferId);
      if (t.status !== 'QUEUED') return [];
      await this.fail(tx, t, code);
      const out: Followup[] = [
        { kind: 'failed', transferId: t.id, reason: code },
      ];
      const allocation = await tx.splitAllocation.findUniqueOrThrow({
        where: { id: t.allocationId },
        select: { executionId: true },
      });
      const { becameFinal } = await this.executions.recompute(
        tx,
        allocation.executionId,
      );
      if (becameFinal)
        out.push({ kind: 'summary', executionId: allocation.executionId });
      return out;
    }, TX_OPTIONS);
    await this.runFollowups(followups);
  }

  /**
   * QUEUED → SUBMITTED. HePaid fixes the fee when the transfer is created, so
   * the reserve is corrected to the real fee here.
   */
  private async markSubmitted(
    tx: Tx,
    t: Transfer,
    remote: ProviderTransfer,
  ): Promise<void> {
    let feeReserved = t.feeReserved;
    const diff = remote.fee - t.feeReserved;
    if (diff !== 0n) {
      const [salary, payout] = await Promise.all([
        this.ledger.userSalary(tx, t.userId),
        this.ledger.userPayoutPending(tx, t.userId),
      ]);
      if (diff < 0n) {
        await this.ledger.post(tx, {
          kind: 'TRANSFER_RELEASE',
          transactionId: t.transactionId,
          description: 'Unused fee reserve released',
          entries: [
            { accountId: payout.id, amount: diff },
            { accountId: salary.id, amount: -diff },
          ],
        });
        feeReserved = remote.fee;
      } else {
        const [row] = await tx.$queryRaw<{ balance: bigint }[]>`
          SELECT balance FROM "LedgerAccount" WHERE id = ${salary.id}::uuid FOR UPDATE`;
        if (BigInt(row.balance) >= diff) {
          await this.ledger.post(tx, {
            kind: 'TRANSFER_RESERVE',
            transactionId: t.transactionId,
            description: 'Extra fee reserved',
            entries: [
              { accountId: salary.id, amount: -diff },
              { accountId: payout.id, amount: diff },
            ],
          });
          feeReserved = remote.fee;
        } else {
          // The fee already left the HePaid wallet; the ledger can't take it
          // from an empty salary balance. Flagged for reconciliation.
          this.logger.error(
            { transferId: t.id, fee: remote.fee.toString() },
            'Transfer fee above the reserve and the salary balance cannot cover it',
          );
        }
      }
    }
    await tx.transfer.update({
      where: { id: t.id },
      data: {
        status: 'SUBMITTED',
        outcomeUncertain: false,
        providerTransferId: remote.id,
        fee: remote.fee,
        feeReserved,
        submittedAt: new Date(),
      },
    });
    await this.transactions.transition(tx, t.transactionId, 'PROCESSING', {
      fee: remote.fee,
      providerReference: t.reference,
    });
  }

  private async settle(
    tx: Tx,
    t: Transfer,
    remote: ProviderTransfer,
  ): Promise<void> {
    const fee = remote.fee <= t.feeReserved ? remote.fee : t.feeReserved;
    const [payout, salary, clearing] = await Promise.all([
      this.ledger.userPayoutPending(tx, t.userId),
      this.ledger.userSalary(tx, t.userId),
      this.ledger.providerClearing(tx),
    ]);
    await this.ledger.post(tx, {
      kind: 'TRANSFER_SETTLE',
      transactionId: t.transactionId,
      description: `Transfer ${t.reference} succeeded`,
      entries: [
        { accountId: payout.id, amount: -t.amount },
        { accountId: clearing.id, amount: t.amount },
      ],
    });
    if (fee > 0n) {
      const feeTxn = await this.transactions.create(tx, {
        userId: t.userId,
        type: 'FEE',
        status: 'SUCCESSFUL',
        amount: fee,
        description: `Transfer fee for ${t.accountName}`,
        sourceType: 'SALARY_ACCOUNT',
        destinationType: 'PROVIDER',
        providerReference: t.reference,
        completedAt: new Date(),
      });
      await this.ledger.post(tx, {
        kind: 'FEE',
        transactionId: feeTxn.id,
        description: `Fee for transfer ${t.reference}`,
        entries: [
          { accountId: payout.id, amount: -fee },
          { accountId: clearing.id, amount: fee },
        ],
      });
    }
    const unused = t.feeReserved - fee;
    if (unused > 0n) {
      await this.ledger.post(tx, {
        kind: 'TRANSFER_RELEASE',
        transactionId: t.transactionId,
        description: 'Unused fee reserve released',
        entries: [
          { accountId: payout.id, amount: -unused },
          { accountId: salary.id, amount: unused },
        ],
      });
    }
    await tx.transfer.update({
      where: { id: t.id },
      data: {
        status: 'SUCCEEDED',
        completedAt: remote.completedAt ?? new Date(),
      },
    });
    await this.transactions.transition(tx, t.transactionId, 'SUCCESSFUL', {
      fee,
    });
    await tx.splitAllocation.update({
      where: { id: t.allocationId },
      data: { status: 'SUCCESSFUL' },
    });
  }

  /** Releases the amount and the reserved fee back to USER_SALARY. */
  private async fail(tx: Tx, t: Transfer, code: string): Promise<void> {
    const [payout, salary] = await Promise.all([
      this.ledger.userPayoutPending(tx, t.userId),
      this.ledger.userSalary(tx, t.userId),
    ]);
    const reserved = t.amount + t.feeReserved;
    await this.ledger.post(tx, {
      kind: 'TRANSFER_RELEASE',
      transactionId: t.transactionId,
      description: `Transfer ${t.reference} failed`,
      entries: [
        { accountId: payout.id, amount: -reserved },
        { accountId: salary.id, amount: reserved },
      ],
    });
    await tx.transfer.update({
      where: { id: t.id },
      data: {
        status: 'FAILED',
        failureReason: code,
        outcomeUncertain: false,
        completedAt: new Date(),
      },
    });
    await this.transactions.transition(tx, t.transactionId, 'FAILED', {
      failureReason: code,
      fee: 0n,
    });
    await tx.splitAllocation.update({
      where: { id: t.allocationId },
      data: {
        status: 'FAILED',
        reasonDetail: `Transfer failed: ${failureText(code)}.`,
      },
    });
    await this.audit.record(
      {
        action: AuditAction.TRANSFER_FAILED,
        actorRole: 'SYSTEM',
        targetType: 'transfer',
        targetId: t.id,
        metadata: { reason: code, amount: t.amount.toString() },
      },
      tx,
    );
  }

  /** The bank sent a settled transfer back: return the amount (HePaid keeps the fee). */
  private async reverse(tx: Tx, t: Transfer): Promise<void> {
    const [salary, clearing] = await Promise.all([
      this.ledger.userSalary(tx, t.userId),
      this.ledger.providerClearing(tx),
    ]);
    const reversal = await this.transactions.create(tx, {
      userId: t.userId,
      type: 'REVERSAL',
      status: 'SUCCESSFUL',
      amount: t.amount,
      description: `Returned transfer to ${t.accountName}`,
      sourceType: 'BENEFICIARY',
      sourceId: t.beneficiaryId,
      destinationType: 'SALARY_ACCOUNT',
      providerReference: t.reference,
      completedAt: new Date(),
    });
    await this.ledger.post(tx, {
      kind: 'TRANSFER_REVERSAL',
      transactionId: reversal.id,
      description: `Transfer ${t.reference} reversed`,
      entries: [
        { accountId: clearing.id, amount: -t.amount },
        { accountId: salary.id, amount: t.amount },
      ],
    });
    await tx.transfer.update({
      where: { id: t.id },
      data: { status: 'REVERSED', reversedAt: new Date() },
    });
    await this.transactions.transition(tx, t.transactionId, 'REVERSED');
    await tx.splitAllocation.update({
      where: { id: t.allocationId },
      data: {
        status: 'REVERSED',
        reasonDetail: 'The receiving bank returned the transfer.',
      },
    });
    await this.audit.record(
      {
        action: AuditAction.TRANSFER_REVERSED,
        actorRole: 'SYSTEM',
        targetType: 'transfer',
        targetId: t.id,
        metadata: { amount: t.amount.toString() },
      },
      tx,
    );
  }

  // ---------------------------------------------------------------- helpers

  private async lock(tx: Tx, transferId: string): Promise<Transfer> {
    await tx.$queryRaw`SELECT id FROM "Transfer" WHERE id = ${transferId}::uuid FOR UPDATE`;
    return tx.transfer.findUniqueOrThrow({ where: { id: transferId } });
  }

  private async readRemote(t: Transfer): Promise<ProviderTransfer | null> {
    try {
      const remote = await this.provider.getTransfer(t.reference);
      await this.attempt(t.id, 'STATUS', remote ? remote.status : 'NOT_FOUND', {
        providerStatus: remote?.status ?? null,
      });
      return remote;
    } catch (err) {
      await this.attempt(t.id, 'STATUS', 'UNCERTAIN', {});
      throw err;
    }
  }

  private async attempt(
    transferId: string,
    kind: 'CREATE' | 'STATUS',
    outcome: string,
    extra: {
      httpStatus?: number | null;
      errorCode?: string | null;
      providerStatus?: string | null;
    },
  ): Promise<void> {
    await this.prisma.transferAttempt.create({
      data: { transferId, kind, outcome, ...extra },
    });
  }

  private async runFollowups(followups: Followup[]): Promise<void> {
    for (const f of followups) {
      try {
        if (f.kind === 'summary') {
          await this.executions.sendSummary(f.executionId);
          continue;
        }
        const t = await this.prisma.transfer.findUniqueOrThrow({
          where: { id: f.transferId },
          include: {
            user: { select: { email: true, firstName: true } },
            beneficiary: { select: { name: true } },
            transaction: { select: { reference: true } },
          },
        });
        if (f.kind === 'receipt') {
          await this.notifications.send({
            userId: t.userId,
            to: t.user.email,
            type: NotificationType.TRANSFER_RECEIPT,
            dedupeKey: `transfer_receipt:${t.id}`,
            target: { type: 'TRANSACTION', id: t.transaction.reference },
            email: transferReceiptEmail({
              firstName: t.user.firstName,
              amount: formatNaira(t.amount),
              fee: formatNaira(t.fee ?? t.feeReserved),
              beneficiaryName: t.beneficiary.name,
              bankName: t.bankName,
              accountNumberMasked: t.accountNumberMasked,
              reference: t.transaction.reference,
              completedAt: t.completedAt ?? new Date(),
            }),
          });
        } else if (f.kind === 'failed') {
          await this.notifications.send({
            userId: t.userId,
            to: t.user.email,
            type: NotificationType.TRANSFER_FAILED,
            dedupeKey: `transfer_failed:${t.id}`,
            target: { type: 'TRANSACTION', id: t.transaction.reference },
            email: transferFailedEmail(
              t.user.firstName,
              formatNaira(t.amount),
              t.beneficiary.name,
              failureText(f.reason),
            ),
          });
        } else {
          await this.notifications.send({
            userId: t.userId,
            to: t.user.email,
            type: NotificationType.TRANSFER_REVERSED,
            dedupeKey: `transfer_reversed:${t.id}`,
            target: { type: 'TRANSACTION', id: t.transaction.reference },
            email: transferReversedEmail(
              t.user.firstName,
              formatNaira(t.amount),
              t.beneficiary.name,
            ),
          });
        }
      } catch (err) {
        this.logger.warn(
          { followup: f.kind, err: (err as Error).message },
          'Transfer follow-up failed',
        );
      }
    }
  }
}
