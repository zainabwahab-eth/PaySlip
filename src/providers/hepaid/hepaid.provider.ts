import { Injectable } from '@nestjs/common';
import type {
  CreateWalletInput,
  FundingAccount,
  PaymentProvider,
  ProviderWallet,
  ProviderWalletStatus,
} from '../payment-provider.js';
import { ProviderRejectedError } from '../provider.error.js';
import { HePaidClient } from './hepaid.client.js';

interface WalletDto {
  id: string;
  reference: string;
  status: 'Pending' | 'Active' | 'Failed' | 'Closed';
  fundingAccount: {
    accountName: string | null;
    accounts: {
      bankCode: string;
      bankName: string | null;
      accountNumber: string;
      accountName: string | null;
    }[];
  } | null;
  failureReason: string | null;
}

/** Provider statuses mapped in one place. */
const STATUS: Record<WalletDto['status'], ProviderWalletStatus> = {
  Pending: 'PENDING',
  Active: 'ACTIVE',
  Failed: 'FAILED',
  Closed: 'CLOSED',
};

function toWallet(w: WalletDto): ProviderWallet {
  return {
    id: w.id,
    reference: w.reference,
    status: STATUS[w.status] ?? 'PENDING',
    accountName: w.fundingAccount?.accountName ?? null,
    accounts: (w.fundingAccount?.accounts ?? []).map((a): FundingAccount => ({
      bankCode: a.bankCode,
      bankName: a.bankName,
      accountNumber: a.accountNumber,
      accountName: a.accountName,
    })),
    failureReason: w.failureReason,
  };
}

@Injectable()
export class HePaidProvider implements PaymentProvider {
  constructor(private readonly client: HePaidClient) {}

  async createWallet(input: CreateWalletInput): Promise<ProviderWallet> {
    const body = {
      reference: input.reference,
      // Never send `phone`: a matching HePaid app user could take control of
      // withdrawals, and HePaid would text an invitation (see provider notes).
      customer: {
        email: input.customer.email,
        name: input.customer.name,
        externalId: input.customer.externalId,
      },
      identity: {
        type: input.identity.type === 'NIN' ? 'Nin' : 'Bvn',
        number: input.identity.number,
      },
      currency: 'NGN',
    };
    return toWallet(
      await this.client.post<WalletDto>(
        '/wallets',
        'create_wallet',
        body,
        input.idempotencyKey,
      ),
    );
  }

  async getWallet(reference: string): Promise<ProviderWallet | null> {
    const res = await this.client.get<WalletDto>(
      `/wallets/${encodeURIComponent(reference)}`,
      'get_wallet',
    );
    if (res.status === 404) return null;
    if (res.error || !res.data) {
      throw new ProviderRejectedError(
        'hepaid',
        res.status,
        res.error?.code ?? 'unknown',
        res.error?.message ?? '',
      );
    }
    return toWallet(res.data);
  }
}
