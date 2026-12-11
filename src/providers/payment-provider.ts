import type { IdType } from '../generated/prisma/enums.js';

/**
 * What PaySplit needs from a payments partner. HePaid is the only
 * implementation; the interface keeps provider details out of the domain
 * code. Transfers, balances and wallet movements are added in later tasks.
 */
export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');

export interface FundingAccount {
  bankCode: string;
  bankName: string | null;
  accountNumber: string;
  accountName: string | null;
}

export type ProviderWalletStatus = 'PENDING' | 'ACTIVE' | 'FAILED' | 'CLOSED';

export interface ProviderWallet {
  id: string;
  reference: string;
  status: ProviderWalletStatus;
  accountName: string | null;
  accounts: FundingAccount[];
  failureReason: string | null;
}

export interface CreateWalletInput {
  /** Our reference (already prefixed). */
  reference: string;
  /** Fresh per attempt (already prefixed). */
  idempotencyKey: string;
  customer: { email: string; name: string; externalId: string };
  identity: { type: IdType; number: string };
}

export interface PaymentProvider {
  createWallet(input: CreateWalletInput): Promise<ProviderWallet>;
  /** Looks a wallet up by our own reference (never through list endpoints). */
  getWallet(reference: string): Promise<ProviderWallet | null>;
}
