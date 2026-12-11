import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  Equals,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  AllocationMethod,
  SplitDestinationType,
  SplitRuleStatus,
  WalletCategory,
  BeneficiaryCategory,
} from '../generated/prisma/enums.js';
import { PageQueryDto } from '../common/dto/page-query.dto.js';
import type { RuleBlocker } from './split-rule-rules.js';
import { RuleHistoryEntryDto } from '../split-engine/split.dto.js';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value;

const MAX_KOBO = 100_000_000_000;

export class CreateSplitRuleDto {
  @ApiProperty({ example: 'Mum monthly', minLength: 1, maxLength: 60 })
  @Transform(trim)
  @IsString()
  @Length(1, 60)
  name!: string;

  @ApiProperty({ enum: SplitDestinationType, example: 'BENEFICIARY' })
  @IsEnum(SplitDestinationType)
  destinationType!: SplitDestinationType;

  @ApiProperty({
    example: '6a1f0c1e-9a8b-4c7d-8e6f-5a4b3c2d1e0f',
    description:
      'Id of one of your wallets or beneficiaries (matching `destinationType`).',
  })
  @IsUUID('4')
  destinationId!: string;

  @ApiProperty({ enum: AllocationMethod, example: 'FIXED' })
  @IsEnum(AllocationMethod)
  method!: AllocationMethod;

  @ApiPropertyOptional({
    example: 10000000,
    description:
      'Kobo, for FIXED (10000000 = ₦100,000.00). Integer from 100 (₦1) to 100000000000.',
  })
  @IsOptional()
  @IsInt()
  @Min(100)
  @Max(MAX_KOBO)
  fixedAmount?: number;

  @ApiPropertyOptional({
    example: 1000,
    description:
      'Basis points, for PERCENTAGE: 1000 = 10%, 1250 = 12.5%, 10000 = 100%. Of the original salary amount.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10_000)
  percentageBps?: number;

  @ApiProperty({
    example: 1,
    minimum: 1,
    maximum: 10,
    description: '1 runs first; ties run in creation order.',
  })
  @IsInt()
  @Min(1)
  @Max(10)
  priority!: number;

  @ApiPropertyOptional({
    example: false,
    default: false,
    description:
      'Create it already `ACTIVE` (the "activate now" choice). Same checks as `POST /split-rules/{id}/activate`: ' +
      'full verification (`TIER_2`) and `confirm: true`.',
  })
  @IsOptional()
  @IsBoolean()
  activate?: boolean;

  @ApiPropertyOptional({
    example: true,
    description: 'Must be `true` when `activate` is true.',
  })
  @IsOptional()
  @IsBoolean()
  confirm?: boolean;
}

/** The destination cannot change: delete the rule and create another instead. */
export class UpdateSplitRuleDto {
  @ApiPropertyOptional({ example: 'Mum monthly', minLength: 1, maxLength: 60 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 60)
  name?: string;

  @ApiPropertyOptional({
    enum: AllocationMethod,
    example: 'PERCENTAGE',
    description: 'Send with the matching value.',
  })
  @IsOptional()
  @IsEnum(AllocationMethod)
  method?: AllocationMethod;

  @ApiPropertyOptional({ example: 10000000, description: 'Kobo, for FIXED.' })
  @IsOptional()
  @IsInt()
  @Min(100)
  @Max(MAX_KOBO)
  fixedAmount?: number;

  @ApiPropertyOptional({
    example: 1500,
    description: 'Basis points, for PERCENTAGE.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10_000)
  percentageBps?: number;

  @ApiPropertyOptional({ example: 2, minimum: 1, maximum: 10 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10)
  priority?: number;

  @ApiPropertyOptional({
    example: true,
    description:
      'Required (`true`) when changing the method, value or priority of an ACTIVE rule, because the change takes ' +
      'effect on the next salary. Otherwise `422 confirmation_required`.',
  })
  @IsOptional()
  @IsBoolean()
  confirm?: boolean;
}

export class ActivateSplitRuleDto {
  @ApiProperty({
    example: true,
    description:
      'Must be `true`: you reviewed the rule and want it to run on your salary.',
  })
  @Equals(true, { message: 'confirm must be true to activate the rule' })
  confirm!: boolean;
}

export class SplitRuleListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    enum: ['all', 'active', 'paused', 'draft'],
    default: 'all',
  })
  @IsOptional()
  @IsIn(['all', 'active', 'paused', 'draft'])
  status: 'all' | 'active' | 'paused' | 'draft' = 'all';

  @ApiPropertyOptional({
    example: 'rent',
    description: 'Rule name or destination name contains (case-insensitive).',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;
}

export class RuleDestinationDto {
  @ApiProperty({ enum: SplitDestinationType, example: 'BENEFICIARY' })
  type!: SplitDestinationType;
  @ApiProperty({ example: '6a1f0c1e-9a8b-4c7d-8e6f-5a4b3c2d1e0f' }) id!: string;
  @ApiProperty({ example: 'Mum' }) name!: string;
  @ApiProperty({
    example: 'FAMILY',
    enum: [
      ...new Set([
        ...Object.values(WalletCategory),
        ...Object.values(BeneficiaryCategory),
      ]),
    ],
  })
  category!: string;
  @ApiPropertyOptional({
    example: 'Sterling bank',
    nullable: true,
    type: String,
    description: 'Beneficiaries only.',
  })
  bankName!: string | null;
  @ApiPropertyOptional({
    example: '******7503',
    nullable: true,
    type: String,
    description: 'Beneficiaries only; masked.',
  })
  accountNumberMasked!: string | null;
  @ApiProperty({
    example: false,
    description: 'The wallet was archived or the beneficiary removed.',
  })
  removed!: boolean;
}

export class SplitRuleDto {
  @ApiProperty({ example: 'b7c2a3f4-1d2e-4f5a-9b8c-7d6e5f4a3b2c' }) id!: string;
  @ApiProperty({ example: 'Mum monthly' }) name!: string;
  @ApiProperty({ type: RuleDestinationDto }) destination!: RuleDestinationDto;
  @ApiProperty({ enum: AllocationMethod, example: 'FIXED' })
  method!: AllocationMethod;
  @ApiPropertyOptional({
    example: 10000000,
    nullable: true,
    type: Number,
    description: 'Kobo, for FIXED.',
  })
  fixedAmount!: bigint | null;
  @ApiPropertyOptional({
    example: null,
    nullable: true,
    type: Number,
    description: 'Basis points, for PERCENTAGE.',
  })
  percentageBps!: number | null;
  @ApiProperty({ example: 'NGN' }) currency!: string;
  @ApiProperty({ example: 1 }) priority!: number;
  @ApiProperty({ enum: SplitRuleStatus, example: 'ACTIVE' })
  status!: SplitRuleStatus;
  @ApiProperty({
    example: true,
    description:
      'Whether the rule will run on the next salary. False when any `blockers` apply.',
  })
  willRun!: boolean;
  @ApiProperty({
    example: [],
    type: [String],
    enum: [
      'draft',
      'paused',
      'kyc_required',
      'destination_removed',
      'over_single_transfer_limit',
    ],
    description:
      'Why it will not run. `over_single_transfer_limit`: a fixed beneficiary amount above the per-transfer limit is ' +
      'skipped with `LIMIT_EXCEEDED`. Lack of funds is reported per execution instead.',
  })
  blockers!: RuleBlocker[];
  @ApiProperty({
    example: 8500000,
    description:
      'Kobo this rule allocated this calendar month (Africa/Lagos), counting only successful allocations.',
  })
  allocatedThisMonth!: bigint;
  @ApiPropertyOptional({
    example: '2026-12-11T10:00:00.000Z',
    nullable: true,
    type: String,
  })
  activatedAt!: Date | null;
  @ApiPropertyOptional({ example: null, nullable: true, type: String })
  pausedAt!: Date | null;
  @ApiProperty({ example: '2026-12-11T10:00:00.000Z' }) createdAt!: Date;
  @ApiProperty({
    example: '2026-12-11T10:00:00.000Z',
    description: 'Last modified.',
  })
  updatedAt!: Date;
}

export class SplitRuleDetailDto extends SplitRuleDto {
  @ApiProperty({
    description:
      'The 20 most recent allocations made by this rule, newest first. Empty until a split has run with it.',
    type: [RuleHistoryEntryDto],
  })
  history!: RuleHistoryEntryDto[];
}
