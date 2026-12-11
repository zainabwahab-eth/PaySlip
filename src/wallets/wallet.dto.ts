import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Max,
  MaxLength,
  Min,
  Matches,
  ValidateIf,
} from 'class-validator';
import {
  AllocationMethod,
  SplitRuleStatus,
  TransactionStatus,
  TransactionType,
  WalletCategory,
  WalletStatus,
} from '../generated/prisma/enums.js';
import { PageQueryDto } from '../common/dto/page-query.dto.js';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value;

/** ₦1,000,000,000 in kobo; also the largest fixed rule amount. */
const MAX_KOBO = 100_000_000_000;

export class CreateWalletDto {
  @ApiProperty({ example: 'Dec Trip Fund', minLength: 1, maxLength: 60 })
  @Transform(trim)
  @IsString()
  @Length(1, 60)
  name!: string;

  @ApiProperty({ enum: WalletCategory, example: 'TRAVEL' })
  @IsEnum(WalletCategory)
  category!: WalletCategory;

  @ApiPropertyOptional({
    example: 150000000,
    description:
      'Optional goal in kobo (integer; 150000000 = ₦1,500,000.00). Informational only: it never locks funds or changes splits.',
    minimum: 1,
    maximum: MAX_KOBO,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_KOBO)
  targetAmount?: number;

  @ApiPropertyOptional({
    example: 'Flights and hotel for December',
    maxLength: 200,
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  description?: string;

  @ApiPropertyOptional({
    example: '#1FA463',
    nullable: true,
    type: String,
    description:
      'Accent colour as #RRGGBB (the "Accent Color" picker). Omit or send `null` to use the default for the category.',
  })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @ValidateIf((_o, v) => v !== null && v !== undefined)
  @Matches(/^#[0-9A-F]{6}$/, {
    message: 'accentColor must be a hex colour like #1FA463',
  })
  accentColor?: string | null;
}

export class UpdateWalletDto {
  @ApiPropertyOptional({
    example: 'Dec Trip Fund',
    minLength: 1,
    maxLength: 60,
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 60)
  name?: string;

  @ApiPropertyOptional({ enum: WalletCategory, example: 'TRAVEL' })
  @IsOptional()
  @IsEnum(WalletCategory)
  category?: WalletCategory;

  @ApiPropertyOptional({
    example: 200000000,
    nullable: true,
    type: Number,
    description: 'Goal in kobo. Send `null` to remove the target.',
  })
  @ValidateIf((_o, v) => v !== null && v !== undefined)
  @IsInt()
  @Min(1)
  @Max(MAX_KOBO)
  targetAmount?: number | null;

  @ApiPropertyOptional({
    example: 'Flights and hotel',
    nullable: true,
    type: String,
    description: 'Send `null` to clear it.',
  })
  @ValidateIf((_o, v) => v !== null && v !== undefined)
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  description?: string | null;

  @ApiPropertyOptional({
    example: '#1FA463',
    nullable: true,
    type: String,
    description:
      'Accent colour as #RRGGBB (the "Accent Color" picker). Omit or send `null` to use the default for the category.',
  })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @ValidateIf((_o, v) => v !== null && v !== undefined)
  @Matches(/^#[0-9A-F]{6}$/, {
    message: 'accentColor must be a hex colour like #1FA463',
  })
  accentColor?: string | null;
}

export class WalletListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    enum: ['active', 'archived'],
    default: 'active',
    description: 'Archived wallets are kept for history.',
  })
  @IsOptional()
  @IsIn(['active', 'archived'])
  status: 'active' | 'archived' = 'active';
}

export class LinkedRuleDto {
  @ApiProperty({ example: 'b7c2a3f4-1d2e-4f5a-9b8c-7d6e5f4a3b2c' }) id!: string;
  @ApiProperty({ example: 'Trip savings' }) name!: string;
  @ApiProperty({ enum: AllocationMethod, example: 'PERCENTAGE' })
  method!: AllocationMethod;
  @ApiPropertyOptional({
    example: null,
    nullable: true,
    type: Number,
    description: 'Kobo, for FIXED rules.',
  })
  fixedAmount!: bigint | null;
  @ApiPropertyOptional({
    example: 2000,
    nullable: true,
    type: Number,
    description: 'Basis points (2000 = 20%), for PERCENTAGE rules.',
  })
  percentageBps!: number | null;
  @ApiProperty({ example: 2 }) priority!: number;
  @ApiProperty({ enum: SplitRuleStatus, example: 'ACTIVE' })
  status!: SplitRuleStatus;
  @ApiProperty({
    example: '2026-12-11T10:00:00.000Z',
    description: 'Last modified.',
  })
  updatedAt!: Date;
}

export class WalletDto {
  @ApiProperty({ example: '0f8b2c7e-4b8a-4a51-9a51-3c1e1d2f9a10' }) id!: string;
  @ApiProperty({ example: 'Dec Trip Fund' }) name!: string;
  @ApiProperty({ enum: WalletCategory, example: 'TRAVEL' })
  category!: WalletCategory;
  @ApiPropertyOptional({
    example: 'Flights and hotel',
    nullable: true,
    type: String,
  })
  description!: string | null;
  @ApiPropertyOptional({
    example: '#1FA463',
    nullable: true,
    type: String,
    description:
      'Accent colour (#RRGGBB); null = the default for the category.',
  })
  accentColor!: string | null;
  @ApiProperty({ enum: WalletStatus, example: 'ACTIVE' }) status!: WalletStatus;
  @ApiProperty({ example: 'NGN' }) currency!: string;
  @ApiProperty({
    example: 161000000,
    description: 'Available balance in kobo (from the ledger).',
  })
  balance!: bigint;
  @ApiPropertyOptional({
    example: 200000000,
    nullable: true,
    type: Number,
    description: 'Kobo.',
  })
  targetAmount!: bigint | null;
  @ApiPropertyOptional({
    example: 80,
    nullable: true,
    type: Number,
    description:
      'Whole percent of the target reached, rounded down; can pass 100. Null without a target.',
  })
  targetProgressPercent!: number | null;
  @ApiPropertyOptional({
    example: 39000000,
    nullable: true,
    type: Number,
    description: 'Kobo still needed; 0 once reached.',
  })
  targetRemaining!: bigint | null;
  @ApiPropertyOptional({ type: LinkedRuleDto, nullable: true })
  linkedRule!: LinkedRuleDto | null;
  @ApiProperty({ example: '2026-12-11T10:00:00.000Z' }) createdAt!: Date;
  @ApiProperty({ example: '2026-12-11T10:00:00.000Z' }) updatedAt!: Date;
}

export class WalletActivityDto {
  @ApiProperty({ example: 'a1b2c3d4-0000-4000-8000-000000000001' }) id!: string;
  @ApiProperty({ example: 'PS20261211K3F9Q2ZD' }) reference!: string;
  @ApiProperty({ enum: TransactionType, example: 'WALLET_ALLOCATION' })
  type!: TransactionType;
  @ApiProperty({
    enum: ['IN', 'OUT'],
    example: 'IN',
    description: 'Into or out of this wallet.',
  })
  direction!: 'IN' | 'OUT';
  @ApiProperty({ example: 17000000, description: 'Kobo.' }) amount!: bigint;
  @ApiProperty({ enum: TransactionStatus, example: 'SUCCESSFUL' })
  status!: TransactionStatus;
  @ApiPropertyOptional({
    example: 'Split from salary',
    nullable: true,
    type: String,
  })
  description!: string | null;
  @ApiProperty({ example: '2026-12-11T10:00:00.000Z' }) createdAt!: Date;
}

export class WalletDetailDto extends WalletDto {
  @ApiProperty({
    example: 170000000,
    description: 'Kobo ever allocated into this wallet (successful).',
  })
  totalAllocated!: bigint;
  @ApiProperty({
    example: 9000000,
    description: 'Kobo moved back to the salary account (successful).',
  })
  totalMovedToSalary!: bigint;
  @ApiProperty({
    example: 0,
    description: 'Kobo in movements not yet final (pending or processing).',
  })
  pendingAmount!: bigint;
  @ApiProperty({
    type: [WalletActivityDto],
    description: 'The 10 most recent movements.',
  })
  recentActivity!: WalletActivityDto[];
}

export class MoveToSalaryDto {
  @ApiProperty({
    example: 2500000,
    description: 'Kobo to move from the wallet back to the salary balance.',
    minimum: 1,
  })
  @IsInt()
  @Min(1)
  @Max(MAX_KOBO)
  amount!: number;

  @ApiPropertyOptional({ example: 'School fees', maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  note?: string;
}

export class WalletMoveDto {
  @ApiProperty({
    example: 'PS20261211K3F9Q2ZD',
    description: 'The new transaction (type WALLET_TO_SALARY).',
  })
  reference!: string;
  @ApiProperty({ example: 2500000 })
  amount!: bigint;
  @ApiProperty({
    example: 9500000,
    description: 'Wallet balance after the move.',
  })
  walletBalance!: bigint;
  @ApiProperty({
    example: 32500000,
    description: 'Unallocated salary balance after the move.',
  })
  salaryBalance!: bigint;
  @ApiProperty({ example: '2026-12-11T10:00:00.000Z' })
  createdAt!: Date;
}
