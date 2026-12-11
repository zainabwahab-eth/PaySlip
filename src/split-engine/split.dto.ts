import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEnum, IsIn, IsOptional } from 'class-validator';
import {
  AllocationMethod,
  AllocationStatus,
  SkipReason,
  SplitDestinationType,
  SplitExecutionStatus,
  SplitRuleStatus,
  SplitTrigger,
  TransferStatus,
} from '../generated/prisma/enums.js';
import { PageQueryDto } from '../common/dto/page-query.dto.js';

export const PREVIEW_BASES = [
  'UNALLOCATED',
  'LAST_SALARY',
  'DECLARED_SALARY',
] as const;
export type PreviewBasis = (typeof PREVIEW_BASES)[number];

export class SplitPreviewRequestDto {
  @ApiPropertyOptional({
    enum: PREVIEW_BASES,
    default: 'UNALLOCATED',
    description:
      '`UNALLOCATED` (default): what Run Now would do with your unallocated salary right now; the percentage base is ' +
      'the unallocated amount. `LAST_SALARY`: how your active rules split your most recent confirmed salary, as an ' +
      'automatic split would (for the rules screen header). `DECLARED_SALARY`: the monthly salary you declared ' +
      '(`PATCH /me/salary-income`), for the "Monthly Salary Baseline" before your first salary arrives. Nothing ' +
      'moves either way.',
  })
  @IsOptional()
  @IsIn(PREVIEW_BASES)
  basis?: PreviewBasis;

  @ApiPropertyOptional({
    default: false,
    description:
      'Also include DRAFT rules (the setup wizard shows the plan before rules can be activated). Each allocation ' +
      'says its rule status; Run Now and automatic splits only ever use ACTIVE rules.',
  })
  @IsOptional()
  @IsBoolean()
  includeDrafts?: boolean;
}

export class AllocationDestinationDto {
  @ApiProperty({ enum: SplitDestinationType, example: 'WALLET' })
  type!: SplitDestinationType;
  @ApiProperty({ example: '6a1f0c1e-9a8b-4c7d-8e6f-5a4b3c2d1e0f' })
  id!: string;
  @ApiProperty({ example: 'Rent' })
  name!: string;
}

export class PreviewAllocationDto {
  @ApiProperty({ example: '0b8c5f7e-1a2b-4c3d-9e8f-7a6b5c4d3e2f' })
  ruleId!: string;
  @ApiProperty({ example: 'Rent 10%' })
  ruleName!: string;
  @ApiProperty({
    enum: SplitRuleStatus,
    example: 'ACTIVE',
    description: 'DRAFT only appears with `includeDrafts: true`.',
  })
  ruleStatus!: SplitRuleStatus;
  @ApiProperty({ type: AllocationDestinationDto })
  destination!: AllocationDestinationDto;
  @ApiProperty({ enum: AllocationMethod, example: 'PERCENTAGE' })
  method!: AllocationMethod;
  @ApiPropertyOptional({ example: null, nullable: true, type: Number })
  fixedAmount!: bigint | null;
  @ApiPropertyOptional({ example: 1000, nullable: true, type: Number })
  percentageBps!: number | null;
  @ApiProperty({ example: 2 })
  priority!: number;
  @ApiProperty({ example: 6000000, description: 'Kobo the rule asks for.' })
  requestedAmount!: bigint;
  @ApiProperty({
    example: 6000000,
    description: 'Kobo that would be allocated (0 when skipped).',
  })
  amount!: bigint;
  @ApiProperty({
    example: 0,
    description: 'Estimated transfer fee reserved (beneficiaries only).',
  })
  fee!: bigint;
  @ApiProperty({
    example: 50000000,
    description: 'Funds left when this rule is evaluated.',
  })
  availableBefore!: bigint;
  @ApiProperty({
    enum: ['WILL_ALLOCATE', 'WILL_SKIP'],
    example: 'WILL_ALLOCATE',
  })
  outcome!: 'WILL_ALLOCATE' | 'WILL_SKIP';
  @ApiPropertyOptional({ enum: SkipReason, nullable: true, example: null })
  skipReason!: SkipReason | null;
}

export class SplitPreviewDto {
  @ApiProperty({ enum: PREVIEW_BASES, example: 'UNALLOCATED' })
  basis!: PreviewBasis;
  @ApiProperty({ example: 'NGN' })
  currency!: string;
  @ApiProperty({
    example: 60000000,
    description: 'Percentage base in kobo.',
  })
  baseAmount!: bigint;
  @ApiProperty({
    example: 60000000,
    description: 'Funds the rules draw from, in kobo.',
  })
  availableAmount!: bigint;
  @ApiProperty({ example: 26000000 })
  totalToWallets!: bigint;
  @ApiProperty({ example: 15000000 })
  totalToBeneficiaries!: bigint;
  @ApiProperty({ example: 0 })
  totalFees!: bigint;
  @ApiProperty({
    example: 41000000,
    description: 'Wallets + beneficiaries + fees.',
  })
  totalAllocated!: bigint;
  @ApiProperty({
    example: 19000000,
    description: 'Stays unallocated in your salary balance.',
  })
  remaining!: bigint;
  @ApiProperty({ example: 4, description: 'Active rules evaluated.' })
  activeRules!: number;
  @ApiProperty({
    example: true,
    description:
      'Whether Run Now can run now: TIER_2, at least one active rule and unallocated funds.',
  })
  canRunNow!: boolean;
  @ApiPropertyOptional({
    example: null,
    nullable: true,
    enum: ['kyc_required', 'no_active_rules', 'nothing_to_split'],
    description: 'Why Run Now cannot run, when it cannot.',
  })
  runNowBlocker!: string | null;
  @ApiProperty({ type: [PreviewAllocationDto] })
  allocations!: PreviewAllocationDto[];
}

export class ExecutionListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: SplitExecutionStatus })
  @IsOptional()
  @IsEnum(SplitExecutionStatus)
  status?: SplitExecutionStatus;

  @ApiPropertyOptional({ enum: SplitTrigger })
  @IsOptional()
  @IsEnum(SplitTrigger)
  trigger?: SplitTrigger;
}

export class SplitExecutionDto {
  @ApiProperty({ example: '5c2e9d1a-7b3f-4e6a-8c9d-0e1f2a3b4c5d' })
  id!: string;
  @ApiProperty({ example: 'SE20261211K3F9Q2ZD' })
  reference!: string;
  @ApiProperty({ enum: SplitTrigger, example: 'AUTO' })
  trigger!: SplitTrigger;
  @ApiProperty({ enum: SplitExecutionStatus, example: 'SUCCESSFUL' })
  status!: SplitExecutionStatus;
  @ApiProperty({ example: 'NGN' })
  currency!: string;
  @ApiPropertyOptional({
    example: 60000000,
    nullable: true,
    type: Number,
    description:
      'The salary that triggered an automatic split (null for Run Now).',
  })
  salaryAmount!: bigint | null;
  @ApiPropertyOptional({ example: '2026-12', nullable: true, type: String })
  payCycle!: string | null;
  @ApiProperty({ example: 60000000, description: 'Percentage base, kobo.' })
  baseAmount!: bigint;
  @ApiProperty({
    example: 60000000,
    description: 'Funds available at the start, kobo.',
  })
  availableAmount!: bigint;
  @ApiProperty({ example: 26000000 })
  totalToWallets!: bigint;
  @ApiProperty({ example: 15000000 })
  totalToBeneficiaries!: bigint;
  @ApiProperty({ example: 0 })
  totalFees!: bigint;
  @ApiProperty({
    example: 19000000,
    description: 'Left unallocated by this run, kobo.',
  })
  remainingAmount!: bigint;
  @ApiProperty({ example: 4 })
  allocationCount!: number;
  @ApiProperty({ example: '2026-12-11T09:00:00.000Z' })
  createdAt!: Date;
  @ApiPropertyOptional({ example: '2026-12-11T09:00:03.000Z', nullable: true })
  completedAt!: Date | null;
}

export class AllocationTransferDto {
  @ApiProperty({ example: 'zw_trf_SE20261211K3F9Q2ZD_0b8c5f7e-…' })
  reference!: string;
  @ApiProperty({ enum: TransferStatus, example: 'SUCCEEDED' })
  status!: TransferStatus;
  @ApiProperty({ example: 'Sterling bank' })
  bankName!: string;
  @ApiProperty({ example: '******7503' })
  accountNumberMasked!: string;
  @ApiProperty({ example: 'DAMILARE SAMUEL OGUNNAIKE' })
  accountName!: string;
  @ApiPropertyOptional({ example: 0, nullable: true, type: Number })
  fee!: bigint | null;
  @ApiPropertyOptional({ example: null, nullable: true, type: String })
  failureReason!: string | null;
}

export class SplitAllocationDto {
  @ApiProperty({ example: 'a1b2c3d4-…' })
  id!: string;
  @ApiProperty({ example: 0, description: 'Evaluation order in the run.' })
  position!: number;
  @ApiProperty({ example: '0b8c5f7e-…' })
  ruleId!: string;
  @ApiProperty({
    example: 'Mum monthly',
    description: 'Rule name when the split ran.',
  })
  ruleName!: string;
  @ApiProperty({ type: AllocationDestinationDto })
  destination!: AllocationDestinationDto;
  @ApiProperty({ enum: AllocationMethod, example: 'FIXED' })
  method!: AllocationMethod;
  @ApiPropertyOptional({ example: 10000000, nullable: true, type: Number })
  fixedAmount!: bigint | null;
  @ApiPropertyOptional({ example: null, nullable: true, type: Number })
  percentageBps!: number | null;
  @ApiProperty({ example: 1 })
  priority!: number;
  @ApiProperty({
    example: 10000000,
    description: 'What the rule asked for, kobo.',
  })
  requestedAmount!: bigint;
  @ApiProperty({
    example: 10000000,
    description: 'What was allocated, kobo (0 when skipped).',
  })
  allocatedAmount!: bigint;
  @ApiProperty({
    example: 60000000,
    description: 'Funds left when the rule was evaluated, kobo.',
  })
  availableBefore!: bigint;
  @ApiProperty({ enum: AllocationStatus, example: 'SUCCESSFUL' })
  status!: AllocationStatus;
  @ApiPropertyOptional({ enum: SkipReason, nullable: true, example: null })
  skipReason!: SkipReason | null;
  @ApiPropertyOptional({
    example: null,
    nullable: true,
    type: String,
    description: 'Why it was skipped or failed, in words.',
  })
  reason!: string | null;
  @ApiPropertyOptional({
    example: 'PS20261211K3F9Q2ZD',
    nullable: true,
    type: String,
    description:
      'Transaction reference (GET /transactions/:reference in Task 6).',
  })
  transactionReference!: string | null;
  @ApiPropertyOptional({ type: AllocationTransferDto, nullable: true })
  transfer!: AllocationTransferDto | null;
}

export class SplitExecutionDetailDto extends SplitExecutionDto {
  @ApiProperty({ type: [SplitAllocationDto] })
  allocations!: SplitAllocationDto[];
}

export class RuleHistoryEntryDto {
  @ApiProperty({ example: '5c2e9d1a-…' })
  executionId!: string;
  @ApiProperty({ example: 'SE20261211K3F9Q2ZD' })
  executionReference!: string;
  @ApiProperty({ enum: SplitTrigger, example: 'AUTO' })
  trigger!: SplitTrigger;
  @ApiProperty({ example: '2026-12-11T09:00:00.000Z' })
  date!: Date;
  @ApiProperty({ example: 10000000 })
  requestedAmount!: bigint;
  @ApiProperty({ example: 10000000 })
  allocatedAmount!: bigint;
  @ApiProperty({ enum: AllocationStatus, example: 'SUCCESSFUL' })
  status!: AllocationStatus;
  @ApiPropertyOptional({ enum: SkipReason, nullable: true, example: null })
  skipReason!: SkipReason | null;
  @ApiPropertyOptional({ example: null, nullable: true, type: String })
  reason!: string | null;
  @ApiPropertyOptional({
    example: 'PS20261211K3F9Q2ZD',
    nullable: true,
    type: String,
  })
  transactionReference!: string | null;
}

export class PartitionRuleDto {
  @ApiProperty({ example: '9b1d2c3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e' })
  ruleId!: string;
  @ApiProperty({ example: 'Rent 10%' })
  ruleName!: string;
  @ApiProperty({ enum: ['WALLET', 'BENEFICIARY'], example: 'WALLET' })
  destinationType!: string;
  @ApiProperty({ example: 'Rent' })
  destinationName!: string;
  @ApiProperty({ enum: AllocationMethod, example: 'PERCENTAGE' })
  method!: AllocationMethod;
  @ApiPropertyOptional({ example: null, nullable: true, type: Number })
  fixedAmount!: bigint | null;
  @ApiPropertyOptional({ example: 1000, nullable: true, type: Number })
  percentageBps!: number | null;
  @ApiProperty({
    example: 8500000,
    description: 'Kobo this rule takes from the baseline (0 when skipped).',
  })
  amount!: bigint;
  @ApiProperty({
    example: 10,
    description: 'Whole percent of the baseline (a bar segment).',
  })
  percent!: number;
  @ApiPropertyOptional({
    enum: SkipReason,
    nullable: true,
    example: null,
    description: 'Why this rule would take nothing from a salary this size.',
  })
  skipReason!: SkipReason | null;
}

export class SalaryPartitionDto {
  @ApiPropertyOptional({
    enum: ['DECLARED_SALARY', 'LAST_SALARY'],
    nullable: true,
    example: 'DECLARED_SALARY',
    description:
      'Where the baseline comes from: the monthly salary on the profile, else the last salary received. Null when neither exists (everything is 0).',
  })
  basis!: 'DECLARED_SALARY' | 'LAST_SALARY' | null;
  @ApiProperty({ example: 85000000, description: '"Monthly Salary Baseline".' })
  baseline!: bigint;
  @ApiProperty({ example: 47750000, description: '"Wallets".' })
  toWallets!: bigint;
  @ApiProperty({ example: 13500000, description: '"Beneficiaries".' })
  toBeneficiaries!: bigint;
  @ApiProperty({
    example: 5000,
    description: 'Estimated transfer fees held for beneficiary transfers.',
  })
  estimatedFees!: bigint;
  @ApiProperty({
    example: 61255000,
    description: '"Total Allocated": wallets + beneficiaries + fees.',
  })
  totalAllocated!: bigint;
  @ApiProperty({
    example: 23745000,
    description:
      '"Spend Account Remainder" / "Total Unallocated": what stays in the salary balance.',
  })
  remainder!: bigint;
  @ApiProperty({ example: 72, description: '"72% of Salary".' })
  percentAllocated!: number;
  @ApiProperty({
    example: 28,
    description: '"28% Left for Living" (100 - percentAllocated).',
  })
  percentLeft!: number;
  @ApiProperty({ example: 6, description: 'Active rules ("6 Split running").' })
  activeRules!: number;
  @ApiProperty({ type: PartitionRuleDto, isArray: true })
  rules!: PartitionRuleDto[];
}
