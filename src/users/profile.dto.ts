import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsInt, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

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
