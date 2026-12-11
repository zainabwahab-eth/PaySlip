import { Injectable } from '@nestjs/common';
import type {
  Bank,
  ResolvedAccount,
  CreateWalletInput,
  CreditWalletInput,
  MovementPage,
  FundingAccount,
  PaymentProvider,
  ProviderTransfer,
  ProviderTransferStatus,
  CreateTransferInput,
  ProviderWallet,
  ProviderWalletStatus,
} from '../payment-provider.js';
import {
  ProviderRejectedError,
  ProviderUnavailableError,
} from '../provider.error.js';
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
  balance?: { available: number; inTransit: number } | null;
}

interface MovementDto {
  id: string;
  type: string;
  amount: number;
  fee: number;
  balanceAfter: number;
  description: string | null;
  reference: string | null;
  createdAt: string;
  sender: { accountName: string | null } | null;
}

interface TransferDto {
  id: string;
  reference: string;
  status: 'Pending' | 'Processing' | 'Succeeded' | 'Failed' | 'Reversed';
  amount: number;
  fee: number | null;
  failureReason: string | null;
  completedAt: string | null;
}

const TRANSFER_STATUS: Record<TransferDto['status'], ProviderTransferStatus> = {
  Pending: 'PENDING',
  Processing: 'PROCESSING',
  Succeeded: 'SUCCEEDED',
  Failed: 'FAILED',
  Reversed: 'REVERSED',
};

function toTransfer(t: TransferDto): ProviderTransfer {
  const status = TRANSFER_STATUS[t.status];
  // An unknown status must never be read as an outcome.
  if (!status) throw new Error(`Unknown HePaid transfer status: ${t.status}`);
  return {
    id: t.id,
    reference: t.reference,
    status,
    amount: BigInt(t.amount),
    fee: BigInt(t.fee ?? 0),
    failureReason: t.failureReason ?? null,
    completedAt: t.completedAt ? new Date(t.completedAt) : null,
  };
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
    balance: w.balance
      ? {
          available: BigInt(w.balance.available),
          inTransit: BigInt(w.balance.inTransit),
        }
      : null,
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

  async listWalletMovements(
    walletReference: string,
    page: number,
    pageSize: number,
  ): Promise<MovementPage> {
    const q = new URLSearchParams({
      page: String(page),
      pageSize: String(pageSize),
    });
    const res = await this.client.get<{
      items: MovementDto[];
      page: number;
      pageSize: number;
      totalCount: number;
    }>(
      `/wallets/${encodeURIComponent(walletReference)}/transactions?${q}`,
      'list_wallet_movements',
    );
    if (res.error || !res.data) {
      throw new ProviderRejectedError(
        'hepaid',
        res.status,
        res.error?.code ?? 'unknown',
        res.error?.message ?? '',
      );
    }
    return {
      page: res.data.page,
      pageSize: res.data.pageSize,
      totalCount: res.data.totalCount,
      items: res.data.items.map((m) => ({
        id: m.id,
        type: m.type,
        // Amounts are integer minor units; BigInt keeps them exact.
        amount: BigInt(m.amount),
        fee: BigInt(m.fee ?? 0),
        balanceAfter: BigInt(m.balanceAfter ?? 0),
        reference: m.reference,
        description: m.description,
        createdAt: new Date(m.createdAt),
        senderName: m.sender?.accountName ?? null,
      })),
    };
  }

  async creditWallet(
    input: CreditWalletInput,
  ): Promise<{ reference: string; status: string }> {
    const data = await this.client.post<{ reference: string; status: string }>(
      `/wallets/${encodeURIComponent(input.walletReference)}/credits`,
      'credit_wallet',
      {
        reference: input.reference,
        amount: Number(input.amount),
        currency: 'NGN',
        narration: input.narration,
      },
      input.reference,
    );
    return { reference: data.reference, status: data.status };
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

  async createTransfer(input: CreateTransferInput): Promise<ProviderTransfer> {
    const data = await this.client.post<TransferDto>(
      '/transfers',
      'create_transfer',
      {
        reference: input.reference,
        amount: Number(input.amount),
        currency: 'NGN',
        recipient: input.recipient,
        narration: input.narration,
        sourceWallet: input.sourceWallet,
      },
      input.reference,
    );
    return toTransfer(data);
  }

  async getTransfer(reference: string): Promise<ProviderTransfer | null> {
    const res = await this.client.get<TransferDto>(
      `/transfers/${encodeURIComponent(reference)}`,
      'get_transfer',
    );
    if (res.status === 404) return null;
    if (res.error || !res.data) {
      throw new ProviderUnavailableError(
        'hepaid',
        `get_transfer: ${res.error?.code ?? res.status}`,
        res.status,
      );
    }
    return toTransfer(res.data);
  }

  async listBanks(): Promise<Bank[]> {
    const res = await this.client.get<Bank[]>(
      '/banks?currency=NGN',
      'list_banks',
    );
    if (res.error || !res.data) {
      throw new ProviderUnavailableError(
        'hepaid',
        `list_banks: ${res.error?.code ?? res.status}`,
        res.status,
      );
    }
    return res.data.map((b) => ({
      code: b.code,
      // Some names arrive with trailing spaces.
      name: b.name.trim(),
      logoUrl: b.logoUrl ?? null,
    }));
  }

  async resolveAccount(
    bankCode: string,
    accountNumber: string,
  ): Promise<ResolvedAccount | null> {
    const q = new URLSearchParams({ currency: 'NGN', bankCode, accountNumber });
    const res = await this.client.get<ResolvedAccount>(
      `/banks/resolve?${q}`,
      'resolve_bank_account',
    );
    // invalid_recipient: no account matches. A 400 is a malformed bank code
    // or account number, which also means "no such account" to the user.
    if (res.error?.code === 'invalid_recipient' || res.status === 400) {
      return null;
    }
    if (res.error || !res.data?.accountName) {
      // no_gateway_available and anything unexpected: we cannot verify now.
      throw new ProviderUnavailableError(
        'hepaid',
        `resolve_bank_account: ${res.error?.code ?? res.status}`,
        res.status,
      );
    }
    return {
      bankCode: res.data.bankCode,
      accountNumber: res.data.accountNumber,
      accountName: res.data.accountName.trim(),
      bankName: res.data.bankName ?? null,
    };
  }
}
