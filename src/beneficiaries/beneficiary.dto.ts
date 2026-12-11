import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import {
  BeneficiaryCategory,
  TransactionStatus,
} from '../generated/prisma/enums.js';
import { PageQueryDto } from '../common/dto/page-query.dto.js';
import { LinkedRuleDto } from '../wallets/wallet.dto.js';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value;
const digitsOnly = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.replace(/[\s-]/g, '') : value;

/** Nigerian NUBAN: 10 digits. */
const ACCOUNT_NUMBER = /^\d{10}$/;
const BANK_CODE = /^\d{3,6}$/;
/** Narration goes on the recipient's bank statement (HePaid allows 100 characters). */
const NARRATION = /^[A-Za-z0-9 .,'&()/:_-]*$/;

export class BankDto {
  @ApiProperty({ example: '232' }) code!: string;
  @ApiProperty({ example: 'Sterling bank' }) name!: string;
  @ApiPropertyOptional({
    example: 'https://…/sterling.png',
    nullable: true,
    type: String,
  })
  logoUrl!: string | null;
}

export class ResolveAccountDto {
  @ApiProperty({ example: '232', description: 'A `code` from GET /banks.' })
  @Transform(trim)
  @IsString()
  @Matches(BANK_CODE, {
    message: 'bankCode must be a bank code from GET /banks',
  })
  bankCode!: string;

  @ApiProperty({
    example: '0068687503',
    description: '10-digit account number (NUBAN).',
  })
  @Transform(digitsOnly)
  @IsString()
  @Matches(ACCOUNT_NUMBER, { message: 'accountNumber must be 10 digits' })
  accountNumber!: string;
}

export class ResolvedAccountDto {
  @ApiProperty({ example: '232' }) bankCode!: string;
  @ApiProperty({ example: 'Sterling bank' }) bankName!: string;
  @ApiProperty({
    example: '0068687503',
    description:
      'The number you sent, echoed back for the confirmation screen.',
  })
  accountNumber!: string;
  @ApiProperty({
    example: 'DAMILARE SAMUEL OGUNNAIKE',
    description: 'Name the bank holds. Show it for confirmation before saving.',
  })
  accountName!: string;
}

export class CreateBeneficiaryDto extends ResolveAccountDto {
  @ApiPropertyOptional({
    example: 'Mum',
    minLength: 1,
    maxLength: 60,
    description:
      'Your label for this person. Optional: defaults to the account name the bank returns.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 60)
  name?: string;

  @ApiProperty({ enum: BeneficiaryCategory, example: 'FAMILY' })
  @IsEnum(BeneficiaryCategory)
  category!: BeneficiaryCategory;

  @ApiPropertyOptional({
    example: 'Monthly support',
    maxLength: 100,
    description: 'Shown on the recipient’s statement.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  @Matches(NARRATION, {
    message:
      "narration may contain letters, digits, spaces and . , ' & ( ) / : _ -",
  })
  narration?: string;
}

export class UpdateBeneficiaryDto {
  @ApiPropertyOptional({ example: 'Mum', minLength: 1, maxLength: 60 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 60)
  name?: string;

  @ApiPropertyOptional({ enum: BeneficiaryCategory, example: 'FAMILY' })
  @IsOptional()
  @IsEnum(BeneficiaryCategory)
  category?: BeneficiaryCategory;

  @ApiPropertyOptional({
    example: 'Monthly support',
    nullable: true,
    type: String,
    description: 'Send `null` to clear it.',
  })
  @ValidateIf((_o, v) => v !== null && v !== undefined)
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  @Matches(NARRATION, {
    message:
      "narration may contain letters, digits, spaces and . , ' & ( ) / : _ -",
  })
  narration?: string | null;

  @ApiPropertyOptional({
    example: '232',
    description:
      'Changing bank details re-checks the account with the bank. Send both fields.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Matches(BANK_CODE, {
    message: 'bankCode must be a bank code from GET /banks',
  })
  bankCode?: string;

  @ApiPropertyOptional({ example: '0068687503' })
  @IsOptional()
  @Transform(digitsOnly)
  @IsString()
  @Matches(ACCOUNT_NUMBER, { message: 'accountNumber must be 10 digits' })
  accountNumber?: string;
}

export class BeneficiaryListQueryDto extends PageQueryDto {}

export class BeneficiaryDto {
  @ApiProperty({ example: '6a1f0c1e-9a8b-4c7d-8e6f-5a4b3c2d1e0f' }) id!: string;
  @ApiProperty({ example: 'Mum' }) name!: string;
  @ApiProperty({ enum: BeneficiaryCategory, example: 'FAMILY' })
  category!: BeneficiaryCategory;
  @ApiProperty({ example: '232' }) bankCode!: string;
  @ApiProperty({ example: 'Sterling bank' }) bankName!: string;
  @ApiProperty({ example: '******7503', description: 'Always masked.' })
  accountNumberMasked!: string;
  @ApiProperty({ example: 'DAMILARE SAMUEL OGUNNAIKE' }) accountName!: string;
  @ApiPropertyOptional({
    example: 'Monthly support',
    nullable: true,
    type: String,
  })
  narration!: string | null;
  @ApiPropertyOptional({ type: LinkedRuleDto, nullable: true })
  linkedRule!: LinkedRuleDto | null;
  @ApiProperty({
    example: 161000000,
    description:
      '"Total Allocated" ("Cumulative Salary Split"): kobo of successful transfers to this beneficiary.',
  })
  totalAllocated!: bigint;
  @ApiPropertyOptional({
    example: '2026-12-25',
    nullable: true,
    type: String,
    description:
      'Lagos date of the next expected split to this beneficiary: the next expected salary date, when its rule is active and a salary day is set. Otherwise null.',
  })
  nextSplitDate!: string | null;
  @ApiProperty({
    example: '2026-12-11T10:00:00.000Z',
    description: 'Date added.',
  })
  createdAt!: Date;
  @ApiProperty({ example: '2026-12-11T10:00:00.000Z' }) updatedAt!: Date;
}

export class BeneficiaryTransferDto {
  @ApiProperty({ example: 'a1b2c3d4-0000-4000-8000-000000000002' }) id!: string;
  @ApiProperty({ example: 'PS20261211K3F9Q2ZD' }) reference!: string;
  @ApiProperty({ example: 10000000, description: 'Kobo.' }) amount!: bigint;
  @ApiProperty({ example: 0, description: 'Kobo.' }) fee!: bigint;
  @ApiProperty({ enum: TransactionStatus, example: 'SUCCESSFUL' })
  status!: TransactionStatus;
  @ApiPropertyOptional({
    example: 'Monthly support',
    nullable: true,
    type: String,
  })
  description!: string | null;
  @ApiProperty({ example: '2026-12-11T10:00:00.000Z' }) createdAt!: Date;
}

export class BeneficiaryDetailDto extends BeneficiaryDto {
  @ApiProperty({
    example: 161000000,
    description: 'Kobo successfully sent to this beneficiary so far.',
  })
  totalSent!: bigint;
  @ApiProperty({
    type: [BeneficiaryTransferDto],
    description: 'The 10 most recent transfers.',
  })
  recentTransfers!: BeneficiaryTransferDto[];
}
