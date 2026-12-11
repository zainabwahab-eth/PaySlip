import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, Matches } from 'class-validator';
import {
  SalaryPartitionDto,
  SplitExecutionDto,
} from '../split-engine/split.dto.js';
import { TransactionDto } from '../transactions/transaction.dto.js';

export class DashboardSalaryAccountDto {
  @ApiProperty({ enum: ['PENDING', 'ACTIVE', 'FAILED'], example: 'ACTIVE' })
  status!: string;
  @ApiPropertyOptional({ example: 'Sterling Bank', nullable: true })
  bankName!: string | null;
  @ApiPropertyOptional({
    example: '0123456789',
    nullable: true,
    description:
      'Your own funding account number, in full so you can share it with your employer.',
  })
  accountNumber!: string | null;
  @ApiPropertyOptional({ example: 'PaySplit / Ada Obi', nullable: true })
  accountName!: string | null;
}

export class DashboardBalancesDto {
  @ApiProperty({
    example: 23750000,
    description: 'Unallocated salary (the "remaining salary"), kobo.',
  })
  salary!: bigint;
  @ApiProperty({
    example: 47750000,
    description: 'Sum of all wallet balances, kobo.',
  })
  wallets!: bigint;
  @ApiProperty({
    example: 0,
    description:
      'Held for beneficiary transfers the bank has not confirmed yet, kobo.',
  })
  inTransit!: bigint;
  @ApiProperty({
    example: 71500000,
    description: 'salary + wallets + inTransit.',
  })
  total!: bigint;
}

export class MonthFlowDto {
  @ApiProperty({ example: '2026-12' })
  month!: string;
  @ApiProperty({
    example: 85000000,
    description: 'Salary that arrived this month (allocations are not income).',
  })
  salaryReceived!: bigint;
  @ApiProperty({ example: 47750000 })
  toWallets!: bigint;
  @ApiProperty({
    example: 0,
    description: 'Moved back from wallets to the salary balance.',
  })
  fromWallets!: bigint;
  @ApiProperty({
    example: 13500000,
    description: 'Transfers the bank confirmed (pending ones are not counted).',
  })
  toBeneficiaries!: bigint;
  @ApiProperty({ example: 5000 })
  fees!: bigint;
  @ApiProperty({ example: 0, description: 'Transfers the bank sent back.' })
  returned!: bigint;
  @ApiProperty({
    example: 61255000,
    description: 'toWallets + toBeneficiaries + fees.',
  })
  totalAllocated!: bigint;
}

export class ExpectedDateDto {
  @ApiProperty({ example: '2026-12-25' })
  date!: string;
  @ApiProperty({
    example: 'expected',
    description:
      'Always "expected": salary may arrive on another day; the split runs when it actually arrives.',
  })
  label!: 'expected';
}

export class SetupStepDto {
  @ApiProperty({ example: 'VERIFY_IDENTITY' })
  key!: string;
  @ApiProperty({ example: 'Verify your identity' })
  title!: string;
  @ApiProperty({ example: true })
  done!: boolean;
}

export class SetupDto {
  @ApiProperty({ example: 67 })
  percent!: number;
  @ApiProperty({ example: false })
  complete!: boolean;
  @ApiProperty({ type: SetupStepDto, isArray: true })
  steps!: SetupStepDto[];
}

export class DashboardWalletDto {
  @ApiProperty({ example: '5c2e9d1a-7b3f-4e6a-8c9d-0e1f2a3b4c5d' })
  id!: string;
  @ApiProperty({ example: 'Emergency' })
  name!: string;
  @ApiProperty({ example: 'EMERGENCY' })
  category!: string;
  @ApiPropertyOptional({ example: '#1FA463', nullable: true, type: String })
  accentColor!: string | null;
  @ApiProperty({ example: 12000000 })
  balance!: bigint;
  @ApiPropertyOptional({ example: 100000000, nullable: true })
  targetAmount!: bigint | null;
}

export class WalletSummaryDto {
  @ApiProperty({ example: 161000000, description: 'Sum of wallet balances.' })
  total!: bigint;
  @ApiProperty({ example: 4 })
  activeWallets!: number;
  @ApiProperty({ example: 4, description: 'Wallets with a target amount.' })
  targetWallets!: number;
}

export class DashboardDto {
  @ApiProperty({ example: 'Ada' })
  firstName!: string;
  @ApiProperty({ enum: ['TIER_0', 'TIER_1', 'TIER_2'], example: 'TIER_2' })
  tier!: string;
  @ApiPropertyOptional({ type: DashboardSalaryAccountDto, nullable: true })
  salaryAccount!: DashboardSalaryAccountDto | null;
  @ApiProperty({ type: DashboardBalancesDto, description: 'From the ledger.' })
  balances!: DashboardBalancesDto;
  @ApiProperty({
    type: MonthFlowDto,
    description: 'This Lagos calendar month, from the ledger.',
  })
  thisMonth!: MonthFlowDto;
  @ApiProperty({
    type: MonthFlowDto,
    isArray: true,
    description: 'The last 6 months, oldest first (the cash-flow chart).',
  })
  monthly!: MonthFlowDto[];
  @ApiPropertyOptional({
    type: ExpectedDateDto,
    nullable: true,
    description: 'Null until you set your salary day.',
  })
  nextExpectedSalaryDate!: ExpectedDateDto | null;
  @ApiPropertyOptional({
    type: ExpectedDateDto,
    nullable: true,
    description:
      'The expected salary date when at least one rule is active, else null. Splits run when salary actually arrives.',
  })
  nextExpectedSplitDate!: ExpectedDateDto | null;
  @ApiProperty({ example: true })
  canRunNow!: boolean;
  @ApiPropertyOptional({
    enum: ['kyc_required', 'no_active_rules', 'nothing_to_split'],
    nullable: true,
    example: null,
  })
  runNowBlocker!: string | null;
  @ApiProperty({ example: 2 })
  activeRules!: number;
  @ApiProperty({ type: SetupDto })
  setup!: SetupDto;
  @ApiProperty({
    type: SalaryPartitionDto,
    description:
      'The "Salary Partition" donut: "Spend Account Remainder" (`remainder`, `percentLeft` "% Left for Living"), ' +
      '"Wallets" and "Beneficiaries" from your active rules against the monthly salary. Same as `GET /split-rules/summary`.',
  })
  salaryPartition!: SalaryPartitionDto;
  @ApiProperty({
    type: WalletSummaryDto,
    description: '"Total in Wallets" card (from the ledger).',
  })
  walletSummary!: WalletSummaryDto;
  @ApiProperty({ type: DashboardWalletDto, isArray: true })
  wallets!: DashboardWalletDto[];
  @ApiProperty({
    type: SplitExecutionDto,
    isArray: true,
    description: 'Latest 5 splits.',
  })
  recentExecutions!: SplitExecutionDto[];
  @ApiProperty({
    type: TransactionDto,
    isArray: true,
    description: 'Latest 5 transactions.',
  })
  recentTransactions!: TransactionDto[];
}

const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export class CashFlowQueryDto {
  @ApiPropertyOptional({
    example: '2026-11-12',
    description:
      'First day (Lagos time), inclusive. Default: 29 days before `to` (day), or the first day of the month 5 months before `to` (month).',
  })
  @IsOptional()
  @Matches(DAY, { message: 'from must be a date like 2026-12-01' })
  from?: string;

  @ApiPropertyOptional({
    example: '2026-12-11',
    description: 'Last day (Lagos time), inclusive. Default: today.',
  })
  @IsOptional()
  @Matches(DAY, { message: 'to must be a date like 2026-12-31' })
  to?: string;

  @ApiPropertyOptional({
    enum: ['day', 'month'],
    default: 'day',
    description: 'At most 92 days, or 24 months.',
  })
  @IsOptional()
  @IsIn(['day', 'month'])
  granularity: 'day' | 'month' = 'day';
}

export class CashFlowPointDto {
  @ApiProperty({
    example: '2026-12-11',
    description: '"YYYY-MM-DD" per day or "YYYY-MM" per month (Lagos time).',
  })
  period!: string;
  @ApiProperty({ example: 85000000 })
  salaryReceived!: bigint;
  @ApiProperty({ example: 47750000 })
  toWallets!: bigint;
  @ApiProperty({ example: 0 })
  fromWallets!: bigint;
  @ApiProperty({
    example: 13500000,
    description: 'Transfers the bank confirmed.',
  })
  toBeneficiaries!: bigint;
  @ApiProperty({ example: 5000 })
  fees!: bigint;
  @ApiProperty({ example: 0 })
  returned!: bigint;
  @ApiProperty({
    example: 61255000,
    description: 'toWallets + toBeneficiaries + fees.',
  })
  totalAllocated!: bigint;
}

export class CashFlowTotalsDto extends CashFlowPointDto {}

export class CashFlowDto {
  @ApiProperty({ example: '2026-11-12' })
  from!: string;
  @ApiProperty({ example: '2026-12-11' })
  to!: string;
  @ApiProperty({ enum: ['day', 'month'], example: 'day' })
  granularity!: 'day' | 'month';
  @ApiProperty({
    type: CashFlowPointDto,
    isArray: true,
    description: 'One point per period, oldest first; empty periods are zero.',
  })
  points!: CashFlowPointDto[];
  @ApiProperty({
    type: CashFlowTotalsDto,
    description: 'The whole range; `period` is "from..to".',
  })
  totals!: CashFlowTotalsDto;
}
