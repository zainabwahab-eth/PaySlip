import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { SalaryAccountStatus } from '../generated/prisma/enums.js';

export class FundingAccountDto {
  @ApiProperty({ example: '035' }) bankCode!: string;
  @ApiPropertyOptional({ example: 'Wema Bank', nullable: true, type: String })
  bankName!: string | null;
  @ApiProperty({ example: '7810234567' }) accountNumber!: string;
  @ApiPropertyOptional({
    example: 'PaySpit - Ada Obi',
    nullable: true,
    type: String,
  })
  accountName!: string | null;
}

export type SalaryAccountNextStep =
  'none' | 'wait' | 'retry' | 'contact_support';

export class SalaryAccountDto {
  @ApiProperty({
    enum: SalaryAccountStatus,
    example: 'ACTIVE',
    description:
      'PENDING: being set up. ACTIVE: ready to receive salary. FAILED: setup did not complete (see nextStep).',
  })
  status!: SalaryAccountStatus;
  @ApiPropertyOptional({ example: 'Wema Bank', nullable: true, type: String })
  bankName!: string | null;
  @ApiPropertyOptional({ example: '7810234567', nullable: true, type: String })
  accountNumber!: string | null;
  @ApiPropertyOptional({
    example: 'PaySpit - Ada Obi',
    nullable: true,
    type: String,
  })
  accountName!: string | null;
  @ApiProperty({
    type: [FundingAccountDto],
    description:
      'Every account number that pays into the salary account. The first is the one to share.',
  })
  accounts!: FundingAccountDto[];
  @ApiProperty({
    example: 'HEPAID',
    description: 'Payment partner that holds the account.',
  })
  provider!: string;
  @ApiPropertyOptional({
    example: '2026-12-11T10:00:00.000Z',
    nullable: true,
    type: String,
  })
  provisionedAt!: string | null;
  @ApiPropertyOptional({
    example: null,
    nullable: true,
    type: String,
    description: 'Machine-readable reason when FAILED.',
  })
  failureReason!: string | null;
  @ApiProperty({
    enum: ['none', 'wait', 'retry', 'contact_support'],
    example: 'none',
  })
  nextStep!: SalaryAccountNextStep;
  @ApiProperty({
    example:
      'Share these details with your employer so your salary is paid into PaySplit.',
  })
  message!: string;
}
