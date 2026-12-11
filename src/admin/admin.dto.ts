import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { PageQueryDto } from '../common/dto/page-query.dto.js';
import {
  KycStatus,
  PayinStatus,
  SalaryPaymentStatus,
  SalarySource,
} from '../generated/prisma/enums.js';
import {
  SplitExecutionDetailDto,
  SplitExecutionDto,
} from '../split-engine/split.dto.js';
import { PAYIN_OVERALL } from './payin-rules.js';

const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const bool = ({ value }: { value: unknown }) =>
  value === 'true' ? true : value === 'false' ? false : value;

/** ₦10,000,000: a sanity cap on test pay-ins. */
export const MAX_PAYIN_KOBO = 1_000_000_000;

// ---------------------------------------------------------------- overview

export class AdminOverviewDto {
  @ApiProperty({
    example: 42,
    description: 'Registered customers (administrators excluded).',
  })
  totalUsers!: number;
  @ApiProperty({
    example: 17,
    description: 'Identity verified (KYC approved).',
  })
  verifiedUsers!: number;
  @ApiProperty({ example: 25 })
  unverifiedUsers!: number;
  @ApiProperty({
    example: 12,
    description:
      'Verified users with an active salary account (can receive a pay-in).',
  })
  payinEligibleUsers!: number;
  @ApiProperty({
    example: 850000000,
    description:
      'Confirmed salary received from outside PaySplit, kobo. Admin test pay-ins are excluded.',
  })
  totalConfirmedSalary!: bigint;
  @ApiProperty({
    example: 30000000,
    description:
      'Confirmed admin test pay-ins, kobo (shown apart, never as customer salary).',
  })
  totalTestSalary!: bigint;
  @ApiProperty({ example: 9 })
  salaryPayments!: number;
  @ApiProperty({ example: 4 })
  payinRuns!: number;
  @ApiProperty({
    example: 1,
    description:
      'Customers whose KYC is under way or waiting on them (IN_PROGRESS, PENDING_REVIEW, ACTION_REQUIRED).',
  })
  pendingVerificationUsers!: number;
  @ApiProperty({
    example: 7,
    description:
      'Customers who have received at least one salary (employer or test pay-in): "disbursed to N employees".',
  })
  salaryRecipients!: number;
  @ApiProperty({
    example: 40,
    description:
      '"Verification rate": verified customers out of all, whole percent.',
  })
  verificationRatePercent!: number;
  @ApiProperty({
    type: () => AdminUserDto,
    isArray: true,
    description:
      '"Recent Users": the 5 newest customers (same rows as GET /admin/users).',
  })
  recentUsers!: AdminUserDto[];
  @ApiProperty({
    type: () => SalaryTransactionDto,
    isArray: true,
    description:
      '"Recent Salary payment": the 5 latest confirmed salaries (same rows as GET /admin/salary-transactions).',
  })
  recentSalaryPayments!: SalaryTransactionDto[];
}

// ---------------------------------------------------------------- users

export class AdminUserListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    example: 'ada',
    description:
      'Name or email contains (case-insensitive), or an exact customer number (`USER0000042`).',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ enum: KycStatus })
  @IsOptional()
  @IsEnum(KycStatus)
  kycStatus?: KycStatus;

  @ApiPropertyOptional({
    description:
      'Only users who can (true) or cannot (false) receive a pay-in.',
  })
  @IsOptional()
  @Transform(bool)
  @IsBoolean()
  payinEligible?: boolean;

  @ApiPropertyOptional({
    description:
      'Only verified (true: KYC approved) or unverified (false) customers.',
  })
  @IsOptional()
  @Transform(bool)
  @IsBoolean()
  verified?: boolean;
}

export class PayinEligibilityDto {
  @ApiProperty({ example: false })
  eligible!: boolean;
  @ApiPropertyOptional({
    enum: [
      'not_a_customer',
      'email_not_verified',
      'identity_not_verified',
      'no_salary_account',
      'salary_account_not_active',
    ],
    nullable: true,
    example: 'identity_not_verified',
  })
  reason!: string | null;
  @ApiPropertyOptional({
    nullable: true,
    example: 'The user has not completed identity verification (KYC).',
  })
  reasonText!: string | null;
}

export class AdminSalaryAccountDto {
  @ApiProperty({ example: 'ACTIVE' })
  status!: string;
  @ApiPropertyOptional({ nullable: true, example: 'Sterling Bank' })
  bankName!: string | null;
  @ApiPropertyOptional({
    nullable: true,
    example: '******6789',
    description: 'Masked: last 4 digits.',
  })
  accountNumber!: string | null;
  @ApiPropertyOptional({ nullable: true })
  accountName!: string | null;
  @ApiPropertyOptional({ nullable: true })
  provisionedAt!: Date | null;
}

export class AdminUserDto {
  @ApiProperty({ example: '5c2e9d1a-7b3f-4e6a-8c9d-0e1f2a3b4c5d' })
  id!: string;
  @ApiProperty({
    example: 'USER0000042',
    description: 'Short customer number.',
  })
  accountId!: string;
  @ApiProperty({ example: 'Ada' })
  firstName!: string;
  @ApiProperty({ example: 'Obi' })
  lastName!: string;
  @ApiProperty({ example: 'ada@example.com' })
  email!: string;
  @ApiProperty({ example: true })
  emailVerified!: boolean;
  @ApiProperty({ enum: KycStatus, example: 'APPROVED' })
  kycStatus!: KycStatus;
  @ApiProperty({
    example: true,
    description: 'Identity verified (KYC approved).',
  })
  verified!: boolean;
  @ApiProperty({ enum: ['TIER_0', 'TIER_1', 'TIER_2'], example: 'TIER_2' })
  tier!: string;
  @ApiPropertyOptional({
    enum: ['PENDING', 'ACTIVE', 'FAILED'],
    nullable: true,
    example: 'ACTIVE',
  })
  salaryAccountStatus!: string | null;
  @ApiProperty({ type: PayinEligibilityDto })
  payin!: PayinEligibilityDto;
  @ApiPropertyOptional({ nullable: true, example: 'NG' })
  country!: string | null;
  @ApiPropertyOptional({
    enum: ['BVN', 'NIN'],
    nullable: true,
    description: 'The ID used for KYC (shown as "BVN + Biometrics").',
  })
  idType!: string | null;
  @ApiPropertyOptional({
    nullable: true,
    example: 28,
    description: 'Expected payday of month.',
  })
  expectedSalaryDay!: number | null;
  @ApiPropertyOptional({ nullable: true, example: 'Talent Nation' })
  employerName!: string | null;
  @ApiPropertyOptional({
    nullable: true,
    example: 25000000,
    description: 'Declared monthly salary, kobo.',
  })
  monthlySalaryAmount!: bigint | null;
  @ApiPropertyOptional({ type: AdminSalaryAccountDto, nullable: true })
  salaryAccount!: AdminSalaryAccountDto | null;
  @ApiProperty({
    example: 285000000,
    description:
      'All confirmed salary received, employer and test pay-ins (kobo).',
  })
  totalSalaryReceived!: bigint;
  @ApiProperty({
    example: true,
    description:
      'A salary was confirmed in the current pay cycle (calendar month, Lagos). The list\'s "Paid" / "Pay salary".',
  })
  paidThisCycle!: boolean;
  @ApiProperty({ example: '2026-12-10T09:00:00.000Z' })
  createdAt!: Date;
}

export class AdminKycDto {
  @ApiProperty({ enum: KycStatus })
  status!: KycStatus;
  @ApiPropertyOptional({ enum: ['BVN', 'NIN'], nullable: true })
  idType!: string | null;
  @ApiPropertyOptional({ example: '*******6789', nullable: true })
  idNumberMasked!: string | null;
  @ApiPropertyOptional({ nullable: true })
  identityStatus!: string | null;
  @ApiPropertyOptional({ nullable: true })
  livenessStatus!: string | null;
  @ApiPropertyOptional({
    nullable: true,
    description: 'When KYC started (first identity submission).',
  })
  startedAt!: Date | null;
  @ApiPropertyOptional({
    nullable: true,
    description: 'Identity (BVN/NIN) passed.',
  })
  identityVerifiedAt!: Date | null;
  @ApiPropertyOptional({
    nullable: true,
    description: 'Selfie liveness passed.',
  })
  livenessVerifiedAt!: Date | null;
  @ApiPropertyOptional({ nullable: true })
  approvedAt!: Date | null;
}

export class AdminBalancesDto {
  @ApiProperty({
    example: 23750000,
    description: 'Unallocated salary, kobo (ledger).',
  })
  salary!: bigint;
  @ApiProperty({ example: 47750000 })
  wallets!: bigint;
  @ApiProperty({ example: 0 })
  inTransit!: bigint;
}

export class AdminSalaryPaymentDto {
  @ApiProperty()
  id!: string;
  @ApiProperty({
    example: 'PS20261211K3F9Q2ZD',
    description: 'The SALARY_IN transaction reference.',
  })
  reference!: string;
  @ApiProperty({ example: 30000000 })
  amount!: bigint;
  @ApiProperty({ enum: SalarySource })
  source!: SalarySource;
  @ApiProperty({
    example: false,
    description: 'An admin test pay-in, not customer salary.',
  })
  isTest!: boolean;
  @ApiProperty({ enum: SalaryPaymentStatus })
  status!: SalaryPaymentStatus;
  @ApiProperty({ example: '2026-12' })
  payCycle!: string;
  @ApiPropertyOptional({ nullable: true })
  senderName!: string | null;
  @ApiProperty()
  receivedAt!: Date;
  @ApiPropertyOptional({
    nullable: true,
    example: 'cycle_already_split',
    description: 'Why the automatic split did not run.',
  })
  splitSkipReason!: string | null;
}

export class AdminWalletDto {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'Rent' }) name!: string;
  @ApiProperty({ example: 'RENT' }) category!: string;
  @ApiProperty({ example: 'ACTIVE' }) status!: string;
  @ApiProperty({ example: 12000000 }) balance!: bigint;
  @ApiPropertyOptional({ nullable: true }) targetAmount!: bigint | null;
  @ApiProperty() createdAt!: Date;
}

export class AdminBeneficiaryDto {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'Mum' }) name!: string;
  @ApiProperty({ example: 'FAMILY' }) category!: string;
  @ApiProperty({ example: 'Sterling Bank' }) bankName!: string;
  @ApiProperty({ example: '******7503' }) accountNumberMasked!: string;
  @ApiProperty({ example: 'DAMILARE SAMUEL OGUNNAIKE' }) accountName!: string;
  @ApiProperty({ example: false }) deleted!: boolean;
  @ApiPropertyOptional({
    example: '2026-12-25',
    nullable: true,
    type: String,
    description:
      '"Next split": the next expected salary date when its rule is active.',
  })
  nextSplitDate!: string | null;
  @ApiProperty() createdAt!: Date;
}

export class AdminRuleDto {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'Rent 10%' }) name!: string;
  @ApiProperty({ example: 'ACTIVE' }) status!: string;
  @ApiProperty({ example: 'WALLET' }) destinationType!: string;
  @ApiProperty({ example: 'Rent' }) destinationName!: string;
  @ApiPropertyOptional({ nullable: true, example: 'GTBank' })
  destinationBankName!: string | null;
  @ApiProperty({ example: 'PERCENTAGE' }) method!: string;
  @ApiPropertyOptional({ nullable: true }) fixedAmount!: bigint | null;
  @ApiPropertyOptional({ nullable: true, example: 1000 })
  percentageBps!: number | null;
  @ApiProperty({ example: 2 }) priority!: number;
  @ApiProperty({
    example: 8500000,
    description: 'Kobo allocated this calendar month (Lagos), successful only.',
  })
  allocatedThisMonth!: bigint;
  @ApiProperty({ example: false }) deleted!: boolean;
  @ApiProperty() createdAt!: Date;
}

export class AdminUserSummaryDto {
  @ApiProperty({ example: 3, description: '"Active Wallet".' })
  activeWallets!: number;
  @ApiProperty({
    example: 278000000,
    description: '"Cumulative balance" of the active wallets (ledger), kobo.',
  })
  walletsBalance!: bigint;
  @ApiProperty({ example: 4, description: '"Saved Beneficiaries".' })
  beneficiaries!: number;
  @ApiProperty({ example: 3, description: '"Across 3 categories".' })
  beneficiaryCategories!: number;
  @ApiProperty({ example: 3, description: '"Active Split Rule".' })
  activeRules!: number;
  @ApiPropertyOptional({
    example: 25,
    nullable: true,
    type: Number,
    description: '"Expected Salary Date": day of the month.',
  })
  expectedSalaryDay!: number | null;
  @ApiPropertyOptional({ example: '2026-12-25', nullable: true, type: String })
  nextExpectedSalaryDate!: string | null;
}

export class AdminUserDetailDto extends AdminUserDto {
  @ApiProperty({ type: AdminUserSummaryDto, description: 'The header cards.' })
  summary!: AdminUserSummaryDto;
  @ApiPropertyOptional({ nullable: true, example: '+234803****567' })
  phoneMasked!: string | null;
  @ApiPropertyOptional({ nullable: true })
  lastLoginAt!: Date | null;
  @ApiProperty({ type: AdminKycDto })
  kyc!: AdminKycDto;
  @ApiProperty({ type: AdminBalancesDto })
  balances!: AdminBalancesDto;
  @ApiProperty({
    type: AdminSalaryPaymentDto,
    isArray: true,
    description: 'Latest 20.',
  })
  salaryPayments!: AdminSalaryPaymentDto[];
  @ApiProperty({ type: AdminWalletDto, isArray: true })
  wallets!: AdminWalletDto[];
  @ApiProperty({ type: AdminBeneficiaryDto, isArray: true })
  beneficiaries!: AdminBeneficiaryDto[];
  @ApiProperty({ type: AdminRuleDto, isArray: true })
  rules!: AdminRuleDto[];
  @ApiProperty({
    type: SplitExecutionDto,
    isArray: true,
    description: 'Latest 20 splits; open one with GET /admin/executions/:id.',
  })
  executions!: SplitExecutionDto[];
}

// ---------------------------------------------------------------- salary transactions

export class SalaryTransactionQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  userId?: string;

  @ApiPropertyOptional({
    example: 'ada',
    description: 'User name or email, or the reference, contains.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ enum: SalaryPaymentStatus })
  @IsOptional()
  @IsEnum(SalaryPaymentStatus)
  status?: SalaryPaymentStatus;

  @ApiPropertyOptional({ enum: SalarySource })
  @IsOptional()
  @IsEnum(SalarySource)
  source?: SalarySource;

  @ApiPropertyOptional({
    description: 'true: admin test pay-ins only; false: customer salary only.',
  })
  @IsOptional()
  @Transform(bool)
  @IsBoolean()
  isTest?: boolean;

  @ApiPropertyOptional({
    example: '2026-12-01',
    description: 'Received on or after this Lagos day.',
  })
  @IsOptional()
  @Matches(DAY, { message: 'from must be a date like 2026-12-01' })
  from?: string;

  @ApiPropertyOptional({
    example: '2026-12-31',
    description: 'Received on or before this Lagos day.',
  })
  @IsOptional()
  @Matches(DAY, { message: 'to must be a date like 2026-12-31' })
  to?: string;
}

export class AdminUserRefDto {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'Ada Obi' }) name!: string;
  @ApiProperty({ example: 'ada@example.com' }) email!: string;
}

export class SalaryTransactionDto extends AdminSalaryPaymentDto {
  @ApiProperty({ type: AdminUserRefDto })
  user!: AdminUserRefDto;
  @ApiPropertyOptional({
    nullable: true,
    example: 'SUCCESSFUL',
    description: 'Status of the automatic split of this salary, if one ran.',
  })
  splitStatus!: string | null;
}

export class SalaryTransactionDetailDto extends SalaryTransactionDto {
  @ApiProperty({
    example: 'zw_payin_PI20261211K3F9Q2ZD',
    description: 'Reference at the payment provider.',
  })
  providerReference!: string;
  @ApiPropertyOptional({ nullable: true })
  providerMovementId!: string | null;
  @ApiProperty({ example: 0 })
  fee!: bigint;
  @ApiPropertyOptional({ nullable: true })
  processedAt!: Date | null;
  @ApiPropertyOptional({
    nullable: true,
    example:
      'Not split: this user already had an automatic split this month (one per pay cycle).',
  })
  splitSkipText!: string | null;
  @ApiPropertyOptional({
    nullable: true,
    description: 'The admin pay-in run, for test credits.',
  })
  payinRunId!: string | null;
  @ApiPropertyOptional({ type: SplitExecutionDetailDto, nullable: true })
  execution!: SplitExecutionDetailDto | null;
}

// ---------------------------------------------------------------- pay-ins

export class PayinPreviewQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;

  @ApiPropertyOptional({
    example: 30000000,
    description:
      "Amount to preview the split with, kobo. Defaults to the user's last salary.",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(100)
  @Max(MAX_PAYIN_KOBO)
  amount?: number;
}

export class CreatePayinDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;

  @ApiProperty({
    example: 30000000,
    minimum: 100,
    maximum: MAX_PAYIN_KOBO,
    description: 'Kobo (₦1 to ₦10,000,000).',
  })
  @IsInt()
  @Min(100)
  @Max(MAX_PAYIN_KOBO)
  amount!: number;
}

export class PayinListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  userId?: string;

  @ApiPropertyOptional({ enum: PayinStatus })
  @IsOptional()
  @IsEnum(PayinStatus)
  status?: PayinStatus;
}

export class PayinPreviewRuleDto {
  @ApiProperty() ruleId!: string;
  @ApiProperty({ example: 'Rent 10%' }) ruleName!: string;
  @ApiProperty({ example: 'WALLET' }) destinationType!: string;
  @ApiProperty({ example: 'Rent' }) destinationName!: string;
  @ApiProperty({ example: 'PERCENTAGE' }) method!: string;
  @ApiPropertyOptional({ nullable: true }) fixedAmount!: bigint | null;
  @ApiPropertyOptional({ nullable: true }) percentageBps!: number | null;
  @ApiProperty({ example: 2 }) priority!: number;
  @ApiProperty({ example: 3000000 }) requestedAmount!: bigint;
  @ApiProperty({ example: 3000000 }) amount!: bigint;
  @ApiProperty({ example: 'WILL_ALLOCATE' }) outcome!: string;
  @ApiPropertyOptional({ nullable: true }) skipReason!: string | null;
}

export class PayinPreviewDto {
  @ApiProperty({ type: AdminUserRefDto })
  user!: AdminUserRefDto;
  @ApiProperty({ type: PayinEligibilityDto })
  eligibility!: PayinEligibilityDto;
  @ApiPropertyOptional({ type: AdminSalaryAccountDto, nullable: true })
  salaryAccount!: AdminSalaryAccountDto | null;
  @ApiProperty({
    example: 30000000,
    description: 'Amount the preview was calculated with, kobo.',
  })
  amount!: bigint;
  @ApiProperty({
    example: true,
    description: 'Whether a pay-in now would be split automatically.',
  })
  willSplit!: boolean;
  @ApiPropertyOptional({
    nullable: true,
    example:
      'Not split: this user already had an automatic split this month (one per pay cycle).',
  })
  willNotSplitReason!: string | null;
  @ApiProperty({
    type: PayinPreviewRuleDto,
    isArray: true,
    description: 'Active rules in run order with the expected result.',
  })
  rules!: PayinPreviewRuleDto[];
  @ApiProperty({ example: 11968300 })
  expectedRemaining!: bigint;
}

export class PayinRunDto {
  @ApiProperty() id!: string;
  @ApiProperty({ example: 'PI20261211K3F9Q2ZD' }) reference!: string;
  @ApiProperty({ type: AdminUserRefDto }) user!: AdminUserRefDto;
  @ApiProperty({ type: AdminUserRefDto }) admin!: AdminUserRefDto;
  @ApiProperty({ example: 30000000, description: 'Submitted amount, kobo.' })
  amountSubmitted!: bigint;
  @ApiPropertyOptional({
    nullable: true,
    example: 30000000,
    description: 'Amount salary intake confirmed, kobo (null until confirmed).',
  })
  amountConfirmed!: bigint | null;
  @ApiProperty({
    enum: PayinStatus,
    example: 'CONFIRMED',
    description: 'The credit itself.',
  })
  status!: PayinStatus;
  @ApiProperty({
    enum: PAYIN_OVERALL,
    example: 'SUCCESSFUL',
    description:
      'Credit plus split: `AWAITING_PROVIDER`, `PAYIN_FAILED`, `AWAITING_CONFIRMATION` (credited, not yet seen by salary intake), ' +
      '`SPLITTING`, `SPLIT_PENDING` (transfers awaiting the bank), `SUCCESSFUL`, `PARTIALLY_COMPLETED`, `SPLIT_FAILED`, `NOT_SPLIT`.',
  })
  overallStatus!: string;
  @ApiProperty({ example: 'zw_payin_PI20261211K3F9Q2ZD' })
  providerReference!: string;
  @ApiPropertyOptional({ nullable: true }) failureReason!: string | null;
  @ApiProperty() createdAt!: Date;
  @ApiPropertyOptional({ nullable: true }) confirmedAt!: Date | null;
}

export class PayinRunDetailDto extends PayinRunDto {
  @ApiPropertyOptional({
    nullable: true,
    example: 'PS20261211K3F9Q2ZD',
    description: 'The salary transaction this credit became.',
  })
  salaryReference!: string | null;
  @ApiPropertyOptional({
    nullable: true,
    example: 'Not split: the user has no active split rules.',
  })
  notSplitReason!: string | null;
  @ApiPropertyOptional({
    type: SplitExecutionDetailDto,
    nullable: true,
    description:
      "The resulting split: each rule's destination, requested and allocated amount, status or skip reason, and the remaining salary.",
  })
  split!: SplitExecutionDetailDto | null;
}

// ---------------------------------------------------------------- admin profile

export class UpdateAdminProfileDto {
  @ApiPropertyOptional({ example: 'Ada' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  firstName?: string;

  @ApiPropertyOptional({ example: 'Obi' })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  lastName?: string;

  @ApiPropertyOptional({
    example: '08031234567',
    description: 'Nigerian mobile number; stored as E.164.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  phone?: string;
}

/** The fields of a response DTO as a plain object type (helpers build plain objects, not class instances). */
export type Fields<T> = { [K in keyof T]: T[K] };
