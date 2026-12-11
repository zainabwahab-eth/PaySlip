import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class UpdateProfileDto {
  @ApiProperty({
    example: 'NG',
    description:
      'ISO 3166-1 alpha-2 country code. Identity verification currently supports `NG` only.',
  })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @Matches(/^[A-Z]{2}$/, {
    message: 'country must be a 2-letter ISO code such as NG',
  })
  country!: string;

  @ApiProperty({
    example: '08031234567',
    description:
      'Mobile number. For NG: 11 digits starting 07, 08 or 09, or +234 followed by 10 digits. Stored as E.164 (+2348031234567).',
  })
  @IsString()
  @MaxLength(20)
  phone!: string;
}

export class UpdateNameDto {
  @ApiProperty({ example: 'Ada' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  firstName!: string;

  @ApiProperty({ example: 'Obi' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  lastName!: string;
}

export class UpdateSalaryDateDto {
  @ApiProperty({
    example: 25,
    minimum: 1,
    maximum: 31,
    description:
      'Day of the month salary usually arrives. Months without that day use their last day.',
  })
  @IsInt()
  @Min(1)
  @Max(31)
  expectedSalaryDay!: number;
}

export class NextSalaryDateDto {
  @ApiProperty({ example: 25, nullable: true, type: Number })
  expectedSalaryDay!: number | null;
  @ApiProperty({
    example: '2026-12-25',
    nullable: true,
    type: String,
    description:
      'Next expected salary date (YYYY-MM-DD, Africa/Lagos). An expectation only: nothing is triggered by it.',
  })
  nextExpectedSalaryDate!: string | null;
  @ApiProperty({
    example: '2026-12-25',
    nullable: true,
    type: String,
    description:
      'Automatic splits run when salary actually arrives, so the expected split date is the same day.',
  })
  nextExpectedSplitDate!: string | null;
  @ApiProperty({
    example: true,
    description: 'Always true: these dates are estimates, not schedules.',
  })
  isEstimate!: boolean;
  @ApiProperty({ example: 'Africa/Lagos' }) timeZone!: string;
}

/** ₦1,000,000,000 in kobo: a generous ceiling that still catches a typo in units. */
export const MAX_MONTHLY_SALARY_KOBO = 100_000_000_000;

export class UpdateSalaryIncomeDto {
  @ApiPropertyOptional({
    example: 'Talent Nation',
    description: 'Who pays the salary (salary setup, "Employer").',
  })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  employerName?: string;

  @ApiPropertyOptional({
    example: 60000000,
    minimum: 100,
    maximum: MAX_MONTHLY_SALARY_KOBO,
    description:
      'Usual monthly salary in kobo (60000000 = ₦600,000.00). Informational: previews use it until the first ' +
      'salary arrives, but splits always use the amount that actually arrives.',
  })
  @IsOptional()
  @IsInt()
  @Min(100)
  @Max(MAX_MONTHLY_SALARY_KOBO)
  monthlySalaryAmount?: number;

  @ApiPropertyOptional({
    example: 25,
    minimum: 1,
    maximum: 31,
    description:
      'Expected payday of the month. Months without that day use their last day.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(31)
  expectedSalaryDay?: number;
}

export class SalaryIncomeDto extends NextSalaryDateDto {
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
    description: 'Kobo. As declared by the user.',
  })
  monthlySalaryAmount!: bigint | null;

  @ApiProperty({
    example: true,
    description:
      'Employer, monthly salary amount and payday are all set (salary setup step 1 done).',
  })
  complete!: boolean;
}

export class OnboardingStepDto {
  @ApiProperty({
    example: 'IDENTITY_VERIFICATION',
    enum: [
      'SIGN_UP',
      'IDENTITY_VERIFICATION',
      'SETUP_CHECKLIST',
      'SALARY_INCOME',
      'FIRST_WALLET',
      'FIRST_BENEFICIARY',
      'FIRST_RULE',
    ],
  })
  key!: string;
  @ApiProperty({ example: 'Profile & Identity Verification' })
  title!: string;
  @ApiProperty({ example: 'Verify using a government-issued ID' })
  description!: string;
  @ApiProperty({ example: false })
  done!: boolean;
}

export class OnboardingDto {
  @ApiProperty({
    example: 50,
    description:
      'Whole percent: each of the 3 steps is a third, and the checklist counts a quarter of its third per item done.',
  })
  percent!: number;
  @ApiProperty({ example: false })
  complete!: boolean;
  @ApiPropertyOptional({
    enum: ['IDENTITY_VERIFICATION', 'SETUP_CHECKLIST'],
    nullable: true,
    example: 'IDENTITY_VERIFICATION',
    description:
      'Which button to show: "Continue to KYC", "Continue to Setup Checklist", or null ("Go To Dashboard").',
  })
  nextStep!: 'IDENTITY_VERIFICATION' | 'SETUP_CHECKLIST' | null;
  @ApiProperty({
    type: OnboardingStepDto,
    isArray: true,
    description: 'Step 1 to 3.',
  })
  steps!: OnboardingStepDto[];
  @ApiProperty({
    type: OnboardingStepDto,
    isArray: true,
    description:
      'The setup checklist: salary income, first wallet, first beneficiary, first rule.',
  })
  checklist!: OnboardingStepDto[];
}
