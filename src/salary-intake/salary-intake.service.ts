import { Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type {
  SalaryAccount,
  SalaryPayment,
} from '../generated/prisma/client.js';
import type { SalarySource } from '../generated/prisma/enums.js';
import { payCycleOf } from '../common/money.js';
import { JobsService, JobType } from '../jobs/jobs.service.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { PAYMENT_PROVIDER } from '../providers/payment-provider.js';
import type {
  PaymentProvider,
  WalletMovement,
} from '../providers/payment-provider.js';
import { TransactionsService } from '../transactions/transactions.service.js';

/** Movement types that count as incoming salary (bank top-ups and credits). */
export const SALARY_MOVEMENT_TYPES = new Set(['TopUp', 'Credit']);
/** A transfer out of the wallet came back (failed late, or the bank reversed it). */
export const RETURNED_WITHDRAWAL_TYPES = new Set([
  'WithdrawalReturned',
  'WithdrawalReversed',
]);
const PAGE_SIZE = 50;
const MAX_PAGES = 4;

export interface CreditInput {
  salaryAccount: Pick<SalaryAccount, 'id' | 'userId'>;
  providerReference: string;
  providerMovementId?: string;
  /** Net kobo that reached the wallet. */
  amount: bigint;
  fee: bigint;
  receivedAt: Date;
  senderName: string | null;
  source: SalarySource;
}

export type CreditOutcome =
  | { created: true; payment: SalaryPayment }
  | { created: false; payment: SalaryPayment };

/**
 * Turns a confirmed provider credit into a SalaryPayment, a SALARY_IN
 * transaction and a ledger posting (PROVIDER_CLEARING → USER_SALARY), all in
 * one database transaction, and enqueues its processing job in the same
 * transaction. The webhook and the poller both call `recordCredit`; the
 * unique (salary account, provider reference) makes the second call a no-op.
 */
@Injectable()
export class SalaryIntakeService {
  private readonly logger = new Logger(SalaryIntakeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerService,
    private readonly transactions: TransactionsService,
    private readonly jobs: JobsService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  async recordCredit(input: CreditInput): Promise<CreditOutcome> {
    if (input.amount <= 0n) throw new Error('A salary credit must be positive');
    const existing = await this.findExisting(input);
    if (existing)
      return {
        created: false,
        payment: await this.attachMovementId(existing, input),
      };

    try {
      const payment = await this.prisma.$transaction(async (tx) => {
        // A credit an administrator started (test pay-in) is recorded through
        // the same path, but marked as test money and linked to its run.
        const payin = await tx.adminPayinRun.findFirst({
          where: {
            providerReference: input.providerReference,
            userId: input.salaryAccount.userId,
          },
          select: { id: true },
        });
        const source: SalarySource = payin ? 'ADMIN' : input.source;
        const transaction = await this.transactions.create(tx, {
          userId: input.salaryAccount.userId,
          type: 'SALARY_IN',
          status: 'SUCCESSFUL',
          amount: input.amount,
          description: payin
            ? 'Test salary (admin pay-in)'
            : input.senderName
              ? `Salary from ${input.senderName}`
              : 'Salary received',
          sourceType: 'EXTERNAL',
          destinationType: 'SALARY_ACCOUNT',
          destinationId: input.salaryAccount.id,
          providerReference: input.providerReference,
          completedAt: input.receivedAt,
        });
        const payment = await tx.salaryPayment.create({
          data: {
            userId: input.salaryAccount.userId,
            salaryAccountId: input.salaryAccount.id,
            providerReference: input.providerReference,
            providerMovementId: input.providerMovementId,
            amount: input.amount,
            fee: input.fee,
            senderName: input.senderName,
            receivedAt: input.receivedAt,
            payCycle: payCycleOf(input.receivedAt),
            source,
            isTest: payin !== null,
            transactionId: transaction.id,
          },
        });
        if (payin) {
          await tx.adminPayinRun.update({
            where: { id: payin.id },
            data: {
              status: 'CONFIRMED',
              salaryPaymentId: payment.id,
              confirmedAt: new Date(),
            },
          });
        }
        const [clearing, salary] = await Promise.all([
          this.ledger.providerClearing(tx),
          this.ledger.userSalary(tx, input.salaryAccount.userId),
        ]);
        await this.ledger.post(tx, {
          kind: 'SALARY_IN',
          transactionId: transaction.id,
          description: `Salary credit ${input.providerReference}`,
          entries: [
            { accountId: clearing.id, amount: -input.amount },
            { accountId: salary.id, amount: input.amount },
          ],
        });
        await this.jobs.enqueue(
          JobType.PROCESS_SALARY_PAYMENT,
          { salaryPaymentId: payment.id },
          { uniqueKey: `process_salary:${payment.id}` },
          tx,
        );
        return payment;
      });
      this.logger.log(
        { salaryPaymentId: payment.id, source: payment.source },
        'Salary credit recorded',
      );
      return { created: true, payment };
    } catch (err) {
      // The other path (webhook or poller) recorded it a moment ago.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        const raced = await this.findExisting(input);
        if (raced) return { created: false, payment: raced };
      }
      throw err;
    }
  }

  /**
   * Reads the salary account's statement (newest first, by our reference)
   * and records every credit newer than the cursor. Stops at the first page
   * that reaches already-processed movements.
   */
  async pollAccount(
    account: SalaryAccount,
  ): Promise<{ seen: number; created: number }> {
    let created = 0;
    let seen = 0;
    let newest = account.pollCursorAt;
    const cursor = account.pollCursorAt?.getTime() ?? 0;

    for (let page = 1; page <= MAX_PAGES; page++) {
      const res = await this.provider.listWalletMovements(
        account.providerReference,
        page,
        PAGE_SIZE,
      );
      let reachedCursor = false;
      for (const m of res.items) {
        if (m.createdAt.getTime() < cursor) {
          reachedCursor = true;
          continue;
        }
        if (!newest || m.createdAt > newest) newest = m.createdAt;
        if (RETURNED_WITHDRAWAL_TYPES.has(m.type) && m.reference) {
          // Re-read that transfer; the reconciler applies whatever HePaid says.
          await this.jobs.enqueue(
            JobType.RECONCILE_TRANSFER,
            { reference: m.reference },
            { uniqueKey: `reconcile_returned:${m.id}` },
          );
          continue;
        }
        if (!isSalaryCredit(m)) continue;
        seen++;
        const outcome = await this.recordCredit({
          salaryAccount: account,
          providerReference: m.reference ?? `movement:${m.id}`,
          providerMovementId: m.id,
          amount: m.amount,
          fee: m.fee,
          receivedAt: m.createdAt,
          senderName: m.senderName,
          source: 'POLL',
        });
        if (outcome.created) created++;
      }
      if (reachedCursor || page * res.pageSize >= res.totalCount) break;
    }

    await this.prisma.salaryAccount.update({
      where: { id: account.id },
      data: { pollCursorAt: newest, lastPolledAt: new Date() },
    });
    return { seen, created };
  }

  private findExisting(input: CreditInput): Promise<SalaryPayment | null> {
    return this.prisma.salaryPayment.findUnique({
      where: {
        salaryAccountId_providerReference: {
          salaryAccountId: input.salaryAccount.id,
          providerReference: input.providerReference,
        },
      },
    });
  }

  /** When the webhook recorded it first, the poller later fills in the movement id. */
  private async attachMovementId(
    payment: SalaryPayment,
    input: CreditInput,
  ): Promise<SalaryPayment> {
    if (payment.providerMovementId || !input.providerMovementId) return payment;
    return this.prisma.salaryPayment.update({
      where: { id: payment.id },
      data: { providerMovementId: input.providerMovementId },
    });
  }
}

export function isSalaryCredit(m: WalletMovement): boolean {
  return SALARY_MOVEMENT_TYPES.has(m.type) && m.amount > 0n;
}
