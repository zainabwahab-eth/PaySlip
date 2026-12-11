import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { KycStatus, Tier, UserRole } from '../generated/prisma/enums.js';

/** The safe public view of a user. Never add password or token fields here. */
export class UserDto {
  @ApiProperty({ example: '0192e0a1-0b6c-7a10-8000-0a1b2c3d4e07' }) id!: string;
  @ApiProperty({
    example: 'PS0000042',
    description:
      'Short customer number for people (profile "Account ID", support).',
  })
  customerRef!: string;
  @ApiProperty({ example: 'Ada' }) firstName!: string;
  @ApiProperty({ example: 'Obi' }) lastName!: string;
  @ApiProperty({ example: 'ada.obi@example.com' }) email!: string;
  @ApiProperty({ enum: UserRole, example: 'USER' }) role!: UserRole;
  @ApiProperty({ example: true }) emailVerified!: boolean;
  @ApiPropertyOptional({ example: 'NG', nullable: true, type: String })
  country!: string | null;
  @ApiPropertyOptional({
    example: '+2348031234567',
    nullable: true,
    type: String,
  })
  phone!: string | null;
  @ApiPropertyOptional({
    example: 25,
    nullable: true,
    type: Number,
    description:
      'Expected salary day of month (1-31). Display only; never triggers a split.',
  })
  expectedSalaryDay!: number | null;
  @ApiPropertyOptional({
    example: 'Talent Nation',
    nullable: true,
    type: String,
  })
  employerName!: string | null;
  @ApiPropertyOptional({
    example: 60000000,
    nullable: true,
    type: Number,
    description: 'Declared monthly salary in kobo. Informational.',
  })
  monthlySalaryAmount!: bigint | null;
  @ApiProperty({ enum: KycStatus, example: 'NOT_STARTED' })
  kycStatus!: KycStatus;
  @ApiProperty({
    enum: Tier,
    example: 'TIER_0',
    description:
      'TIER_0: email verified (configure wallets, beneficiaries, draft rules). TIER_1: ID verified. ' +
      'TIER_2: full KYC approved (salary account, rule activation, transfers).',
  })
  tier!: Tier;
  @ApiPropertyOptional({
    example: '2026-12-11T09:30:00.000Z',
    nullable: true,
    type: String,
    description:
      'When the password was last changed or reset ("Last updated"). Null if never changed since sign-up.',
  })
  passwordUpdatedAt!: string | null;
  @ApiProperty({ example: '2026-12-11T09:30:00.000Z' }) createdAt!: string;
}

/** `42` → `PS0000042`. */
export function customerRef(n: number): string {
  return `PS${String(n).padStart(7, '0')}`;
}

export function toUserDto(user: {
  id: string;
  customerNumber: number;
  firstName: string;
  lastName: string;
  email: string;
  role: UserRole;
  emailVerifiedAt: Date | null;
  country: string | null;
  phone: string | null;
  expectedSalaryDay: number | null;
  employerName: string | null;
  monthlySalaryAmount: bigint | null;
  kycStatus: KycStatus;
  tier: Tier;
  passwordChangedAt: Date | null;
  createdAt: Date;
}): UserDto {
  return {
    id: user.id,
    customerRef: customerRef(user.customerNumber),
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    role: user.role,
    emailVerified: user.emailVerifiedAt !== null,
    country: user.country,
    phone: user.phone,
    expectedSalaryDay: user.expectedSalaryDay,
    employerName: user.employerName,
    monthlySalaryAmount: user.monthlySalaryAmount,
    kycStatus: user.kycStatus,
    tier: user.tier,
    passwordUpdatedAt: user.passwordChangedAt?.toISOString() ?? null,
    createdAt: user.createdAt.toISOString(),
  };
}
