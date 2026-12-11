import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { AuditAction, AuditService } from '../audit/audit.service.js';
import { FieldEncryptionService } from '../common/crypto/field-encryption.js';
import { AppException } from '../common/errors/app.exception.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import { Prisma } from '../generated/prisma/client.js';
import type { SalaryAccount } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { HePaidClient } from '../providers/hepaid/hepaid.client.js';
import { PAYMENT_PROVIDER } from '../providers/payment-provider.js';
import type {
  PaymentProvider,
  ProviderWallet,
} from '../providers/payment-provider.js';
import {
  ProviderRejectedError,
  ProviderUnavailableError,
} from '../providers/provider.error.js';
import type {
  SalaryAccountDto,
  SalaryAccountNextStep,
} from './salary-account.dto.js';

/** A PENDING account untouched for this long may be retried by the user. */
const STALE_PENDING_MS = 60_000;

/** Provider errors that will not go away by trying again. */
const PERMANENT_FAILURES = new Set([
  'customer_has_wallet',
  'wallets_not_available',
  'product_disabled',
]);

/**
 * The user's dedicated salary account is a HePaid wallet, created after KYC
 * approval. References are deterministic (one per user), so a lost response
 * is recovered by looking the wallet up by reference. Each attempt uses a
 * fresh Idempotency-Key because HePaid stores 4xx answers against a key.
 */
@Injectable()
export class SalaryAccountService {
  private readonly logger = new Logger(SalaryAccountService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly hepaid: HePaidClient,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
    private readonly crypto: FieldEncryptionService,
    private readonly audit: AuditService,
  ) {}

  referenceFor(userId: string): string {
    return `${this.hepaid.prefix}sa_${userId}`;
  }

  /** Creates the PENDING record inside the KYC approval transaction. */
  async createPending(
    userId: string,
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    await tx.salaryAccount.upsert({
      where: { userId },
      create: { userId, providerReference: this.referenceFor(userId) },
      update: {},
    });
  }

  /** Creates the wallet at HePaid (or recovers it) and records the outcome. Never throws for provider problems. */
  async provision(userId: string): Promise<SalaryAccount> {
    const account = await this.prisma.salaryAccount.findUniqueOrThrow({
      where: { userId },
    });
    if (account.status === 'ACTIVE') return account;

    const [user, kyc] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({ where: { id: userId } }),
      this.prisma.kycVerification.findUnique({ where: { userId } }),
    ]);
    if (!kyc || kyc.status !== 'APPROVED') {
      throw new Error('Salary account provisioning requires approved KYC');
    }

    const claimed = await this.prisma.salaryAccount.update({
      where: { id: account.id },
      data: {
        attempts: { increment: 1 },
        status: 'PENDING',
        failureReason: null,
      },
    });

    let wallet: ProviderWallet | null;
    try {
      wallet = await this.provider.createWallet({
        reference: claimed.providerReference,
        idempotencyKey: `${claimed.providerReference}_a${claimed.attempts}`,
        customer: {
          email: user.email,
          name: `${user.firstName} ${user.lastName}`,
          externalId: `${this.hepaid.prefix}user_${user.id}`,
        },
        identity: {
          type: kyc.idType,
          number: this.crypto.decrypt(kyc.idNumberEncrypted),
        },
      });
    } catch (err) {
      if (
        err instanceof ProviderRejectedError &&
        err.code === 'duplicate_reference'
      ) {
        // An earlier attempt created it but we never saw the answer.
        wallet = await this.lookup(claimed.providerReference);
      } else if (
        err instanceof ProviderRejectedError &&
        err.code === 'wallet_in_progress'
      ) {
        return claimed;
      } else if (
        err instanceof ProviderRejectedError ||
        err instanceof ProviderUnavailableError
      ) {
        const reason =
          err instanceof ProviderRejectedError
            ? err.code
            : 'provider_unavailable';
        return this.markFailed(claimed, reason);
      } else {
        throw err;
      }
    }
    return wallet
      ? this.apply(claimed, wallet)
      : this.markFailed(claimed, 'provider_unavailable');
  }

  /** The user's account; a PENDING one is refreshed from HePaid (by our reference). */
  async getForUser(userId: string): Promise<SalaryAccount | null> {
    const account = await this.prisma.salaryAccount.findUnique({
      where: { userId },
    });
    if (!account || account.status !== 'PENDING' || account.attempts === 0)
      return account;
    const wallet = await this.lookup(account.providerReference);
    return wallet ? this.apply(account, wallet) : account;
  }

  async retry(userId: string): Promise<SalaryAccount> {
    const account = await this.prisma.salaryAccount.findUnique({
      where: { userId },
    });
    if (!account) throw notFound();
    const stalePending =
      account.status === 'PENDING' &&
      Date.now() - account.updatedAt.getTime() > STALE_PENDING_MS;
    const retryableFailure =
      account.status === 'FAILED' &&
      !PERMANENT_FAILURES.has(account.failureReason ?? '');
    if (!stalePending && !retryableFailure) {
      throw new AppException(
        ErrorCode.SALARY_ACCOUNT_NOT_RETRYABLE,
        account.status === 'ACTIVE'
          ? 'Your salary account is already active.'
          : account.status === 'PENDING'
            ? 'Your salary account is still being set up. Try again in a minute.'
            : 'This problem needs PaySplit support. Please contact us.',
        HttpStatus.CONFLICT,
        { status: account.status, nextStep: nextStepFor(account) },
      );
    }
    return this.provision(userId);
  }

  toDto(account: SalaryAccount): SalaryAccountDto {
    const next = nextStepFor(account);
    return {
      status: account.status,
      bankName: account.bankName,
      accountNumber: account.accountNumber,
      accountName: account.accountName,
      accounts: (account.accounts as SalaryAccountDto['accounts'] | null) ?? [],
      provider: account.provider,
      provisionedAt: account.provisionedAt?.toISOString() ?? null,
      failureReason: account.failureReason,
      nextStep: next,
      message: MESSAGES[next],
    };
  }

  private async lookup(reference: string): Promise<ProviderWallet | null> {
    try {
      return await this.provider.getWallet(reference);
    } catch (err) {
      this.logger.warn(
        { err: (err as Error).message },
        'Salary account lookup failed',
      );
      return null;
    }
  }

  private async apply(
    account: SalaryAccount,
    wallet: ProviderWallet,
  ): Promise<SalaryAccount> {
    if (wallet.status === 'PENDING') {
      return this.prisma.salaryAccount.update({
        where: { id: account.id },
        data: { providerWalletId: wallet.id },
      });
    }
    if (wallet.status !== 'ACTIVE') {
      return this.markFailed(
        account,
        wallet.failureReason ? 'gateway_refused' : 'wallet_not_active',
        wallet.id,
      );
    }
    const primary = wallet.accounts[0];
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.salaryAccount.update({
        where: { id: account.id },
        data: {
          status: 'ACTIVE',
          providerWalletId: wallet.id,
          bankName: primary?.bankName ?? null,
          accountNumber: primary?.accountNumber ?? null,
          accountName: primary?.accountName ?? wallet.accountName,
          accounts: wallet.accounts as unknown as Prisma.InputJsonValue,
          failureReason: null,
          provisionedAt: account.provisionedAt ?? new Date(),
        },
      });
      if (account.status !== 'ACTIVE') {
        await this.audit.record(
          {
            action: AuditAction.SALARY_ACCOUNT_PROVISIONED,
            actorRole: 'SYSTEM',
            targetType: 'SalaryAccount',
            targetId: account.id,
            metadata: {
              userId: account.userId,
              provider: account.provider,
              accounts: wallet.accounts.length,
            },
          },
          tx,
        );
      }
      return updated;
    });
  }

  private async markFailed(
    account: SalaryAccount,
    reason: string,
    walletId?: string,
  ): Promise<SalaryAccount> {
    this.logger.warn(
      { userId: account.userId, reason },
      'Salary account provisioning failed',
    );
    const updated = await this.prisma.salaryAccount.update({
      where: { id: account.id },
      data: {
        status: 'FAILED',
        failureReason: reason,
        ...(walletId && { providerWalletId: walletId }),
      },
    });
    await this.audit.recordSafely({
      action: AuditAction.SALARY_ACCOUNT_FAILED,
      actorRole: 'SYSTEM',
      targetType: 'SalaryAccount',
      targetId: account.id,
      metadata: { userId: account.userId, reason, attempt: account.attempts },
    });
    return updated;
  }
}

function nextStepFor(account: SalaryAccount): SalaryAccountNextStep {
  if (account.status === 'ACTIVE') return 'none';
  if (account.status === 'PENDING') return 'wait';
  return PERMANENT_FAILURES.has(account.failureReason ?? '')
    ? 'contact_support'
    : 'retry';
}

const MESSAGES: Record<SalaryAccountNextStep, string> = {
  none: 'Share these details with your employer or payroll team so your salary is paid into PaySplit.',
  wait: 'Your salary account is being set up. Check again in a moment.',
  retry:
    'We could not finish setting up your salary account. Try again with POST /api/v1/salary-account/retry.',
  contact_support:
    'We could not set up your salary account. Please contact PaySplit support.',
};

function notFound(): AppException {
  return new AppException(
    ErrorCode.NOT_FOUND,
    'You do not have a salary account yet. It is created when identity verification is approved.',
    HttpStatus.NOT_FOUND,
  );
}

export { notFound as salaryAccountNotFound };
