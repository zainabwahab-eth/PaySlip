import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsUUID, Matches } from 'class-validator';
import { PostingKind } from '../generated/prisma/enums.js';

const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export class StatementQueryDto {
  @ApiProperty({
    example: '2026-12-01',
    description: 'First day (Lagos time), inclusive.',
  })
  @Matches(DAY, { message: 'from must be a date like 2026-12-01' })
  from!: string;

  @ApiProperty({
    example: '2026-12-31',
    description:
      'Last day (Lagos time), inclusive. At most 366 days after `from`.',
  })
  @Matches(DAY, { message: 'to must be a date like 2026-12-31' })
  to!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'A wallet to state instead of the salary balance.',
  })
  @IsOptional()
  @IsUUID('4')
  walletId?: string;

  @ApiPropertyOptional({ enum: ['json', 'csv'], default: 'json' })
  @IsOptional()
  @IsIn(['json', 'csv'])
  format: 'json' | 'csv' = 'json';
}

export class StatementLineDto {
  @ApiProperty({ example: '2026-12-11T09:00:00.000Z' })
  date!: Date;
  @ApiPropertyOptional({ example: 'PS20261211K3F9Q2ZD', nullable: true })
  reference!: string | null;
  @ApiProperty({ enum: PostingKind, example: 'TRANSFER_RESERVE' })
  kind!: PostingKind;
  @ApiProperty({ example: 'Transfer to Landlord' })
  description!: string;
  @ApiProperty({
    example: -15002500,
    description: 'Signed kobo: positive in, negative out.',
  })
  amount!: bigint;
  @ApiProperty({
    example: 34997500,
    description: 'Balance after this line, kobo.',
  })
  balance!: bigint;
}

export class StatementDto {
  @ApiProperty({ example: 'Salary balance' })
  account!: string;
  @ApiProperty({ example: '2026-12-01' })
  from!: string;
  @ApiProperty({ example: '2026-12-31' })
  to!: string;
  @ApiProperty({ example: 'NGN' })
  currency!: string;
  @ApiProperty({ example: 0 })
  openingBalance!: bigint;
  @ApiProperty({ example: 50000000 })
  totalCredits!: bigint;
  @ApiProperty({ example: 15002500 })
  totalDebits!: bigint;
  @ApiProperty({
    example: 34997500,
    description: 'openingBalance + totalCredits - totalDebits.',
  })
  closingBalance!: bigint;
  @ApiProperty({ type: StatementLineDto, isArray: true })
  lines!: StatementLineDto[];
}
