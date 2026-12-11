import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import { PageQueryDto } from '../common/dto/page-query.dto.js';
import {
  TransactionStatus,
  TransactionType,
} from '../generated/prisma/enums.js';

const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export const DIRECTIONS = ['IN', 'OUT', 'INTERNAL'] as const;
export type Direction = (typeof DIRECTIONS)[number];
/** The history screen's tabs: All, Wallets, Transfers. */
export const GROUPS = ['all', 'wallets', 'transfers'] as const;
export type Group = (typeof GROUPS)[number];

export const COUNTERPARTY_TYPES = [
  'WALLET',
  'BENEFICIARY',
  'SALARY_ACCOUNT',
  'EXTERNAL',
  'PROVIDER',
] as const;
export type CounterpartyType = (typeof COUNTERPARTY_TYPES)[number];

export class TransactionListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: TransactionType })
  @IsOptional()
  @IsEnum(TransactionType)
  type?: TransactionType;

  @ApiPropertyOptional({ enum: TransactionStatus })
  @IsOptional()
  @IsEnum(TransactionStatus)
  status?: TransactionStatus;

  @ApiPropertyOptional({
    enum: GROUPS,
    default: 'all',
    description:
      'The history tabs. `wallets`: moves into and out of wallets. `transfers`: transfers to beneficiaries, ' +
      'their fees and transfers the bank returned. Combines with the other filters.',
  })
  @IsOptional()
  @IsIn(GROUPS)
  group?: Group;

  @ApiPropertyOptional({
    enum: DIRECTIONS,
    description:
      '`IN` money that arrived (salary, returned transfers), `OUT` money that left (transfers, fees), ' +
      '`INTERNAL` moves between your salary balance and your wallets. The history tabs: Wallets = INTERNAL, Transfer = OUT. ' +
      'With `walletId` or `beneficiaryId`, the direction is relative to that wallet or beneficiary (the wallet ' +
      'activity tabs): `IN` = money into the wallet (allocations) or back from the beneficiary (returned transfers), ' +
      '`OUT` = money out of the wallet (moved to salary) or sent to the beneficiary.',
  })
  @IsOptional()
  @IsIn(DIRECTIONS)
  direction?: Direction;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Only movements into or out of this wallet.',
  })
  @IsOptional()
  @IsUUID('4')
  walletId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Only transfers to (or returned from) this beneficiary.',
  })
  @IsOptional()
  @IsUUID('4')
  beneficiaryId?: string;

  @ApiPropertyOptional({
    example: '2026-12-01',
    description: 'From this day (Lagos time), inclusive.',
  })
  @IsOptional()
  @Matches(DAY, { message: 'from must be a date like 2026-12-01' })
  from?: string;

  @ApiPropertyOptional({
    example: '2026-12-31',
    description: 'Up to this day (Lagos time), inclusive.',
  })
  @IsOptional()
  @Matches(DAY, { message: 'to must be a date like 2026-12-31' })
  to?: string;

  @ApiPropertyOptional({
    example: 'Rent',
    description: 'Search the reference or the description (case-insensitive).',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(64)
  q?: string;
}

export class CounterpartyDto {
  @ApiProperty({ enum: COUNTERPARTY_TYPES, example: 'BENEFICIARY' })
  type!: CounterpartyType;
  @ApiPropertyOptional({
    example: '5c2e9d1a-7b3f-4e6a-8c9d-0e1f2a3b4c5d',
    nullable: true,
  })
  id!: string | null;
  @ApiProperty({ example: 'Landlord' })
  name!: string;
  @ApiPropertyOptional({
    example: 'RENT',
    nullable: true,
    type: String,
    description:
      'The wallet or beneficiary category (e.g. `SAVINGS`, `FAMILY`); `SALARY` for salary, `FEES` for transfer fees.',
  })
  category!: string | null;
}

export class TransactionDto {
  @ApiProperty({ example: 'PS20261211K3F9Q2ZD' })
  reference!: string;
  @ApiProperty({ enum: TransactionType, example: 'BENEFICIARY_TRANSFER' })
  type!: TransactionType;
  @ApiProperty({
    enum: TransactionStatus,
    example: 'SUCCESSFUL',
    description:
      '`PENDING`/`PROCESSING` means the outcome is not known yet (never shown as failed). `REVERSED` means the bank returned the money.',
  })
  status!: TransactionStatus;
  @ApiProperty({ example: 'Successful' })
  statusLabel!: string;
  @ApiProperty({ enum: DIRECTIONS, example: 'OUT' })
  direction!: Direction;
  @ApiProperty({ example: 15000000, description: 'Kobo.' })
  amount!: bigint;
  @ApiProperty({ example: 2500, description: 'Fee in kobo (transfers).' })
  fee!: bigint;
  @ApiProperty({ example: 'NGN' })
  currency!: string;
  @ApiPropertyOptional({ example: 'Transfer to Landlord', nullable: true })
  description!: string | null;
  @ApiProperty({ type: CounterpartyDto })
  counterparty!: CounterpartyDto;
  @ApiProperty({ example: '2026-12-11T09:00:00.000Z' })
  createdAt!: Date;
  @ApiPropertyOptional({ example: '2026-12-11T09:04:12.000Z', nullable: true })
  completedAt!: Date | null;
}

export class TransactionSplitDto {
  @ApiProperty({ example: '5c2e9d1a-7b3f-4e6a-8c9d-0e1f2a3b4c5d' })
  executionId!: string;
  @ApiProperty({ example: 'SE20261211K3F9Q2ZD' })
  executionReference!: string;
  @ApiProperty({ enum: ['AUTO', 'MANUAL'], example: 'AUTO' })
  trigger!: string;
  @ApiProperty({ example: '9a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d' })
  ruleId!: string;
  @ApiProperty({
    example: 'Rent',
    description: 'Rule name when the split ran.',
  })
  ruleName!: string;
}

export class TransactionTransferDto {
  @ApiProperty({
    enum: ['QUEUED', 'SUBMITTED', 'SUCCEEDED', 'FAILED', 'REVERSED'],
    example: 'SUCCEEDED',
  })
  status!: string;
  @ApiProperty({ example: 'Sterling Bank' })
  bankName!: string;
  @ApiProperty({ example: '******7503' })
  accountNumberMasked!: string;
  @ApiProperty({ example: 'DAMILARE SAMUEL OGUNNAIKE' })
  accountName!: string;
  @ApiProperty({ example: 'PaySplit Rent' })
  narration!: string;
  @ApiPropertyOptional({ example: '2026-12-11T09:00:05.000Z', nullable: true })
  submittedAt!: Date | null;
  @ApiPropertyOptional({ example: null, nullable: true })
  reversedAt!: Date | null;
}

export class TransactionSalaryDto {
  @ApiPropertyOptional({ example: 'ACME LTD', nullable: true })
  senderName!: string | null;
  @ApiProperty({ example: '2026-12-11T08:00:00.000Z' })
  receivedAt!: Date;
  @ApiProperty({ example: '2026-12' })
  payCycle!: string;
  @ApiProperty({
    enum: ['WEBHOOK', 'POLL', 'ADMIN'],
    example: 'POLL',
    description:
      'How we learned of it: provider webhook, wallet poll, or an admin test pay-in.',
  })
  source!: string;
}

export class TransactionDetailDto extends TransactionDto {
  @ApiPropertyOptional({
    example: 'ps_trf_SE20261211K3F9Q2ZD_9a1b…',
    nullable: true,
    description: 'Reference at the payment provider (settlement reference).',
  })
  providerReference!: string | null;
  @ApiPropertyOptional({
    example: 'The bank rejected the account details',
    nullable: true,
    description: 'Why it failed or was returned, in plain words.',
  })
  failureReason!: string | null;
  @ApiPropertyOptional({
    example:
      'The money is back in your salary balance. Check the beneficiary details, then use Run Now.',
    nullable: true,
    description:
      'What happens next or what you can do, when it is not simply complete.',
  })
  nextStep!: string | null;
  @ApiProperty({
    example: true,
    description: 'A receipt is available (successful transactions only).',
  })
  receiptAvailable!: boolean;
  @ApiPropertyOptional({
    type: TransactionSplitDto,
    nullable: true,
    description: 'The split and rule that created it.',
  })
  split!: TransactionSplitDto | null;
  @ApiPropertyOptional({ type: TransactionTransferDto, nullable: true })
  transfer!: TransactionTransferDto | null;
  @ApiPropertyOptional({ type: TransactionSalaryDto, nullable: true })
  salary!: TransactionSalaryDto | null;
}

export class ReceiptPartyDto {
  @ApiProperty({ example: 'Landlord' })
  name!: string;
  @ApiPropertyOptional({ example: 'Sterling Bank ******7503', nullable: true })
  detail!: string | null;
}

export class ReceiptDto {
  @ApiProperty({ example: 'PS20261211K3F9Q2ZD' })
  reference!: string;
  @ApiProperty({ example: 'Transfer receipt' })
  title!: string;
  @ApiProperty({ enum: TransactionType, example: 'BENEFICIARY_TRANSFER' })
  type!: TransactionType;
  @ApiProperty({ example: 'SUCCESSFUL' })
  status!: string;
  @ApiProperty({ example: 15000000 })
  amount!: bigint;
  @ApiProperty({ example: 2500 })
  fee!: bigint;
  @ApiProperty({ example: 15002500, description: 'Amount plus fee, in kobo.' })
  total!: bigint;
  @ApiProperty({ example: '₦150,025.00' })
  totalFormatted!: string;
  @ApiProperty({ example: 'NGN' })
  currency!: string;
  @ApiProperty({ type: ReceiptPartyDto })
  from!: ReceiptPartyDto;
  @ApiProperty({ type: ReceiptPartyDto })
  to!: ReceiptPartyDto;
  @ApiPropertyOptional({ example: 'Transfer to Landlord', nullable: true })
  description!: string | null;
  @ApiPropertyOptional({
    nullable: true,
    example: 'ps_trf_SE20261211K3F9Q2ZD_9a1b…',
  })
  providerReference!: string | null;
  @ApiProperty({ example: '2026-12-11T09:04:12.000Z' })
  completedAt!: Date;
  @ApiProperty({ example: '11 Dec 2026, 10:04 WAT' })
  completedAtLocal!: string;
}

export class ReceiptQueryDto {
  @ApiPropertyOptional({ enum: ['json', 'pdf'], default: 'json' })
  @IsOptional()
  @IsIn(['json', 'pdf'])
  format: 'json' | 'pdf' = 'json';
}

export const FLOWS = ['moneyIn', 'moneyOut'] as const;
export type Flow = (typeof FLOWS)[number];

/** Activity of one wallet or beneficiary: the Money in / Money out tabs and the search box. */
export class ActivityQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    enum: FLOWS,
    description:
      'Wallet: `moneyIn` = allocations into it, `moneyOut` = moves back to salary. Beneficiary: `moneyOut` = ' +
      'transfers sent, `moneyIn` = transfers the bank returned. Leave out for both.',
  })
  @IsOptional()
  @IsIn(FLOWS)
  flow?: Flow;

  @ApiPropertyOptional({
    example: 'Rent',
    description: 'Search the reference or the description.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(64)
  q?: string;
}

/** Turns an activity query into the history query for one wallet or beneficiary. */
export function activityToListQuery(
  q: ActivityQueryDto,
  scope: { walletId?: string; beneficiaryId?: string },
): TransactionListQueryDto {
  return Object.assign(new TransactionListQueryDto(), {
    page: q.page,
    limit: q.limit,
    q: q.q,
    direction: q.flow ? (q.flow === 'moneyIn' ? 'IN' : 'OUT') : undefined,
    ...scope,
  });
}
