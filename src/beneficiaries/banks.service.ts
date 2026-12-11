import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { AppException } from '../common/errors/app.exception.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import {
  PAYMENT_PROVIDER,
  type Bank,
  type PaymentProvider,
  type ResolvedAccount,
} from '../providers/payment-provider.js';
import { ProviderUnavailableError } from '../providers/provider.error.js';

/** HePaid caches its bank list for a day, so we do too. */
const BANKS_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Bank list and account-name lookups through the payment provider. The list
 * is cached in memory (one Cloud Run instance); a failed refresh keeps
 * serving the last good list.
 */
@Injectable()
export class BanksService {
  private cache: {
    banks: Bank[];
    byCode: Map<string, Bank>;
    at: number;
  } | null = null;
  private inflight: Promise<Bank[]> | null = null;

  constructor(
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProvider,
  ) {}

  async list(): Promise<Bank[]> {
    if (this.cache && Date.now() - this.cache.at < BANKS_TTL_MS)
      return this.cache.banks;
    this.inflight ??= this.refresh().finally(() => (this.inflight = null));
    return this.inflight;
  }

  /** The bank for a code, or `422 bank_not_supported`. */
  async get(code: string): Promise<Bank> {
    await this.list();
    const bank = this.cache?.byCode.get(code);
    if (!bank) {
      throw new AppException(
        ErrorCode.BANK_NOT_SUPPORTED,
        'This bank is not supported for transfers. Pick a bank from GET /banks.',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    return bank;
  }

  /**
   * Name enquiry for a bank account. `422 account_not_resolved` when the bank
   * has no such account; `503 provider_unavailable` when it cannot be checked now.
   */
  async resolve(
    bankCode: string,
    accountNumber: string,
  ): Promise<ResolvedAccount & { bankName: string }> {
    const bank = await this.get(bankCode);
    let resolved: ResolvedAccount | null;
    try {
      resolved = await this.provider.resolveAccount(bankCode, accountNumber);
    } catch (err) {
      if (err instanceof ProviderUnavailableError) {
        throw AppException.providerUnavailable(
          'We could not check this account with the bank right now. Please try again shortly.',
        );
      }
      throw err;
    }
    if (!resolved) {
      throw new AppException(
        ErrorCode.ACCOUNT_NOT_RESOLVED,
        'No account matches this bank and account number. Check the details and try again.',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    // The provider's bankName is often null (always, in the sandbox): use the list's.
    return {
      ...resolved,
      bankCode,
      accountNumber,
      bankName: resolved.bankName ?? bank.name,
    };
  }

  private async refresh(): Promise<Bank[]> {
    try {
      const banks = await this.provider.listBanks();
      this.cache = {
        banks,
        byCode: new Map(banks.map((b) => [b.code, b])),
        at: Date.now(),
      };
      return banks;
    } catch (err) {
      if (this.cache) {
        // Keep the last good list and try again in 5 minutes.
        this.cache.at = Date.now() - BANKS_TTL_MS + 5 * 60 * 1000;
        return this.cache.banks;
      }
      if (err instanceof ProviderUnavailableError)
        throw AppException.providerUnavailable();
      throw err;
    }
  }
}
