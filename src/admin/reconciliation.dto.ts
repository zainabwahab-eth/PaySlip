import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';

export class ReconciliationQueryDto {
  @ApiPropertyOptional({
    description:
      'Check one customer only (the ledger-wide checks still run; the platform HePaid total is then null).',
  })
  @IsOptional()
  @IsUUID('4')
  userId?: string;
}

export class ReconLedgerChecksDto {
  @ApiProperty({
    example: 0,
    description: 'Postings whose entries do not sum to 0 (must be 0).',
  })
  unbalancedPostings!: number;

  @ApiProperty({
    example: 0,
    description:
      'Ledger accounts whose cached balance differs from the sum of their entries (must be 0).',
  })
  cachedBalanceDrift!: number;

  @ApiProperty({
    example: 15000000,
    description: 'Sum of every customer ledger account (from entries), kobo.',
  })
  customerTotal!: bigint;

  @ApiProperty({
    example: -15000000,
    description:
      'PROVIDER_CLEARING balance (from entries), kobo. Mirrors the money held at HePaid, so it is negative.',
  })
  providerClearing!: bigint;

  @ApiProperty({ description: 'customerTotal == −providerClearing.' })
  clearingMatchesCustomers!: boolean;
}

export class ReconProviderTotalsDto {
  @ApiProperty({ example: 3 }) walletsChecked!: number;
  @ApiProperty({ example: 0 }) walletsUnreachable!: number;

  @ApiPropertyOptional({
    nullable: true,
    example: 15000000,
    description:
      'Sum of available + in transit across the checked HePaid wallets; null if any was unreachable.',
  })
  hepaidTotal!: bigint | null;

  @ApiPropertyOptional({
    nullable: true,
    example: 0,
    description:
      "hepaidTotal − (−providerClearing); 0 when PaySplit's books equal the money at HePaid.",
  })
  differenceFromClearing!: bigint | null;
}

export class ReconAccountDto {
  @ApiProperty() userId!: string;
  @ApiProperty({ example: 'Ada Obi' }) name!: string;
  @ApiProperty({ example: 'ada@example.com' }) email!: string;
  @ApiProperty({ example: 'zw_wallet_…' }) walletReference!: string;
  @ApiProperty({ example: 12000000, description: 'Unallocated salary (kobo).' })
  ledgerSalary!: bigint;
  @ApiProperty({ example: 3000000 }) ledgerWallets!: bigint;
  @ApiProperty({
    example: 0,
    description: 'Held for transfers not settled yet.',
  })
  ledgerPayoutPending!: bigint;
  @ApiProperty({ example: 15000000 }) ledgerTotal!: bigint;
  @ApiPropertyOptional({ nullable: true, example: 15000000 }) hepaidAvailable!:
    bigint | null;
  @ApiPropertyOptional({ nullable: true, example: 0 }) hepaidInTransit!:
    bigint | null;
  @ApiPropertyOptional({ nullable: true, example: 15000000 }) hepaidTotal!:
    bigint | null;
  @ApiPropertyOptional({
    nullable: true,
    example: 0,
    description: 'HePaid total − ledger total.',
  })
  difference!: bigint | null;
  @ApiProperty({ example: 0 }) openTransfers!: number;
  @ApiProperty({ enum: ['MATCH', 'IN_FLIGHT', 'MISMATCH', 'UNREACHABLE'] })
  status!: string;
  @ApiProperty() explanation!: string;
}

export class ReconciliationDto {
  @ApiProperty() checkedAt!: Date;

  @ApiProperty({
    enum: ['BALANCED', 'IN_FLIGHT', 'MISMATCH', 'INCOMPLETE'],
    description:
      'BALANCED: every check passed. IN_FLIGHT: differences explained by unsettled transfers. INCOMPLETE: a wallet could not be read. MISMATCH: investigate.',
  })
  status!: string;

  @ApiProperty({ type: ReconLedgerChecksDto }) ledger!: ReconLedgerChecksDto;
  @ApiProperty({ type: ReconProviderTotalsDto })
  provider!: ReconProviderTotalsDto;
  @ApiProperty({ type: ReconAccountDto, isArray: true })
  accounts!: ReconAccountDto[];
}
