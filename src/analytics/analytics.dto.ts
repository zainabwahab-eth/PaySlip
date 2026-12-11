import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, Matches } from 'class-validator';
import { CashFlowPointDto } from '../dashboard/dashboard.dto.js';

const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export class AnalyticsRangeDto {
  @ApiPropertyOptional({
    example: '2026-07-01',
    description:
      'First day (Lagos time), inclusive. Default: the first day of the month 5 months before `to` (6 months).',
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
}

export class AnalyticsCashFlowQueryDto extends AnalyticsRangeDto {
  @ApiPropertyOptional({
    enum: ['day', 'month'],
    default: 'month',
    description: 'At most 92 days, or 24 months.',
  })
  @IsOptional()
  @IsIn(['day', 'month'])
  granularity: 'day' | 'month' = 'month';
}

export class FlowChangeDto {
  @ApiPropertyOptional({
    example: 18,
    nullable: true,
    type: Number,
    description:
      'Percent change, one decimal ("+18% from last month"). Null when the previous period is 0.',
  })
  salaryReceived!: number | null;
  @ApiPropertyOptional({ example: 2.5, nullable: true, type: Number })
  toWallets!: number | null;
  @ApiPropertyOptional({ example: -2.5, nullable: true, type: Number })
  toBeneficiaries!: number | null;
  @ApiPropertyOptional({ example: 12.4, nullable: true, type: Number })
  totalAllocated!: number | null;
}

export class AnalyticsCashFlowDto {
  @ApiProperty({ example: '2026-07-01' })
  from!: string;
  @ApiProperty({ example: '2026-12-11' })
  to!: string;
  @ApiProperty({ enum: ['day', 'month'], example: 'month' })
  granularity!: 'day' | 'month';
  @ApiProperty({
    type: CashFlowPointDto,
    isArray: true,
    description: 'Bars: `toWallets` up, `toBeneficiaries` down. Oldest first.',
  })
  points!: CashFlowPointDto[];
  @ApiProperty({ type: CashFlowPointDto, description: 'This period.' })
  totals!: CashFlowPointDto;
  @ApiPropertyOptional({
    type: CashFlowPointDto,
    nullable: true,
    description: 'The same length of time just before `from`.',
  })
  previousTotals!: CashFlowPointDto | null;
  @ApiProperty({ type: FlowChangeDto })
  change!: FlowChangeDto;
}

export class InflowCardDto {
  @ApiProperty({
    example: 70000000,
    description: '"Total Confirmed Inflow" (ledger).',
  })
  amount!: bigint;
  @ApiProperty({ example: 2, description: '"From 2 incoming payment".' })
  payments!: number;
  @ApiProperty({
    example: 100,
    description:
      '"100% Settled": share of those payments whose split has been handled.',
  })
  settledPercent!: number;
}

export class DistributedCardDto {
  @ApiProperty({
    example: 25250000,
    description:
      '"Total Funds Distributed": to wallets + to beneficiaries (bank-confirmed).',
  })
  amount!: bigint;
  @ApiProperty({ example: 36, description: '"36% ratio": of the inflow.' })
  ratioPercent!: number;
}

export class RuleExecutionCardDto {
  @ApiProperty({
    example: 100,
    description:
      '"Rule Execution Success": settled allocations out of all finished ones (settled, skipped, failed, returned).',
  })
  successPercent!: number;
  @ApiProperty({ example: 4, description: '"4 Settled".' })
  settled!: number;
  @ApiProperty({
    example: 0,
    description: '"0 held": transfers still with the bank.',
  })
  held!: number;
  @ApiProperty({
    example: 0,
    description: '"0 condition skips": rules skipped (e.g. not enough money).',
  })
  skipped!: number;
  @ApiProperty({ example: 0 })
  failed!: number;
  @ApiProperty({ example: 0, description: 'Transfers the bank sent back.' })
  returned!: number;
}

export class TargetAttainmentCardDto {
  @ApiProperty({
    example: 50,
    description:
      '"Monthly Target Attainment": active rules that were paid this Lagos month.',
  })
  percent!: number;
  @ApiProperty({
    example: 2,
    description: '"2 total monthly rules configured".',
  })
  activeRules!: number;
  @ApiProperty({ example: 1, description: '"1 of 2 Met".' })
  met!: number;
  @ApiProperty({ example: 3, description: 'Wallets with a target amount.' })
  walletsWithTarget!: number;
  @ApiProperty({
    example: 1,
    description: 'Of those, wallets at or above their target.',
  })
  walletTargetsReached!: number;
}

export class AnalyticsSummaryDto {
  @ApiProperty({ example: '2026-07-01' })
  from!: string;
  @ApiProperty({ example: '2026-12-11' })
  to!: string;
  @ApiProperty({ type: InflowCardDto })
  inflow!: InflowCardDto;
  @ApiProperty({ type: DistributedCardDto })
  distributed!: DistributedCardDto;
  @ApiProperty({ type: RuleExecutionCardDto })
  ruleExecution!: RuleExecutionCardDto;
  @ApiProperty({ type: TargetAttainmentCardDto })
  targetAttainment!: TargetAttainmentCardDto;
}
