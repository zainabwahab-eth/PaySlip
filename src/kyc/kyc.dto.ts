import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsString, Matches, MaxLength } from 'class-validator';
import {
  IdType,
  KycStatus,
  KycStepStatus,
  Tier,
} from '../generated/prisma/enums.js';
import { SalaryAccountDto } from '../salary-account/salary-account.dto.js';
import type { KycNextStep } from './kyc-rules.js';

const stripSpaces = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.replace(/\s+/g, '') : value;

export class SubmitIdentityDto {
  @ApiProperty({
    enum: IdType,
    example: 'NIN',
    description: 'Which Nigerian identifier to verify.',
  })
  @IsIn(Object.values(IdType))
  idType!: IdType;

  @ApiProperty({
    example: '70123456789',
    description:
      '11-digit NIN or BVN. Sandbox test values: NIN `70123456789`, BVN `22222222222`. Stored encrypted; never returned in full.',
  })
  @Transform(stripSpaces)
  @IsString()
  @Matches(/^\d{11}$/, { message: 'idNumber must be exactly 11 digits' })
  idNumber!: string;
}

export class SubmitLivenessDto {
  @ApiProperty({
    description:
      'Selfie as base64 (a `data:image/jpeg;base64,` prefix is accepted). JPEG or PNG, 2 KB to 5 MB. ' +
      'Used for a liveness check and a face match against the ID photo, then discarded.',
    example: '/9j/4AAQSkZJRgABAQAAAQABAAD...',
  })
  @IsString()
  @MaxLength(7_200_000)
  selfieImage!: string;
}

export class KycStepsDto {
  @ApiProperty({
    enum: ['PENDING', 'PASSED'],
    example: 'PASSED',
    description: 'Country and phone saved (PATCH /me/profile).',
  })
  profile!: 'PENDING' | 'PASSED';
  @ApiProperty({ enum: KycStepStatus, example: 'PASSED' })
  identity!: KycStepStatus;
  @ApiProperty({ enum: KycStepStatus, example: 'PENDING' })
  liveness!: KycStepStatus;
}

export class KycStatusDto {
  @ApiProperty({ enum: KycStatus, example: 'IN_PROGRESS' }) status!: KycStatus;
  @ApiProperty({ enum: Tier, example: 'TIER_1' }) tier!: Tier;
  @ApiProperty({ type: KycStepsDto }) steps!: KycStepsDto;
  @ApiPropertyOptional({ enum: IdType, nullable: true, example: 'NIN' })
  idType!: IdType | null;
  @ApiPropertyOptional({ example: '*******6789', nullable: true, type: String })
  idNumberMasked!: string | null;
  @ApiProperty({
    example: 5,
    description: 'Liveness attempts left before verification is rejected.',
  })
  livenessAttemptsRemaining!: number;
  @ApiPropertyOptional({
    example: null,
    nullable: true,
    type: String,
    description:
      'Why the last step failed: identity_not_found, identity_in_use, no_face, multiple_faces, not_live, face_mismatch.',
  })
  failureReason!: string | null;
  @ApiProperty({
    enum: [
      'complete_profile',
      'country_not_supported',
      'submit_identity',
      'submit_liveness',
      'contact_support',
      'none',
    ],
    example: 'submit_liveness',
  })
  nextStep!: KycNextStep;
  @ApiProperty({ example: 'Take a selfie to finish verification.' })
  message!: string;
  @ApiPropertyOptional({ example: null, nullable: true, type: String })
  approvedAt!: string | null;
  @ApiPropertyOptional({
    type: SalaryAccountDto,
    nullable: true,
    description: 'Present once KYC is approved.',
  })
  salaryAccount!: SalaryAccountDto | null;
}
