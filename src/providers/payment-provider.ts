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

/**
 * Wallet movement type as the provider reports it: TopUp, Credit, Withdrawal,
 * WithdrawalReturned, WithdrawalReversed, WalletCredit, PersonCredit, MoveIn,
 * MoveOut. Kept as a string so a new type never breaks parsing.
 */
export type MovementType = string;

export interface WalletMovement {
  id: string;
  type: MovementType;
  /** Signed kobo: positive into the wallet. A top-up is already net of its fee. */
  amount: bigint;
  fee: bigint;
  balanceAfter: bigint;
  reference: string | null;
  description: string | null;
  createdAt: Date;
  senderName: string | null;
}

export interface MovementPage {
  items: WalletMovement[];
  page: number;
  pageSize: number;
  totalCount: number;
}

export interface CreditWalletInput {
  walletReference: string;
  /** Our credit reference (prefixed); also the Idempotency-Key. */
  reference: string;
  amount: bigint;
  narration: string;
}

export interface Bank {
  code: string;
  name: string;
  logoUrl: string | null;
}

export interface ResolvedAccount {
  bankCode: string;
  accountNumber: string;
  /** Name the bank holds for the account. */
  accountName: string;
  /** Sometimes null (the sandbox never returns it). */
  bankName: string | null;
}

export interface PaymentProvider {
  /** Banks transfers can go to (NGN). */
  listBanks(): Promise<Bank[]>;
  /**
   * Name enquiry. Returns null when no account matches (`invalid_recipient`);
   * throws ProviderUnavailableError when the lookup cannot be made.
   */
  resolveAccount(
    bankCode: string,
    accountNumber: string,
  ): Promise<ResolvedAccount | null>;
  /** Newest first. Looked up by our wallet reference. */
  listWalletMovements(
    walletReference: string,
    page: number,
    pageSize: number,
  ): Promise<MovementPage>;
  /** Credits a wallet from the organisation balance (test pay-ins). Settles inside the request. */
  creditWallet(
    input: CreditWalletInput,
  ): Promise<{ reference: string; status: string }>;
  createWallet(input: CreateWalletInput): Promise<ProviderWallet>;
  /** Looks a wallet up by our own reference (never through list endpoints). */
  getWallet(reference: string): Promise<ProviderWallet | null>;
}
