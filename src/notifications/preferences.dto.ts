import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';

export class ChannelPreferencesDto {
  @ApiProperty({
    example: true,
    description: '"Email Notification". Off = no optional emails.',
  })
  email!: boolean;
  @ApiProperty({
    example: true,
    description: '"Push Notification". Stored; not delivered yet.',
  })
  push!: boolean;
  @ApiProperty({
    example: false,
    description: '"SMS Notification". Stored; not delivered yet.',
  })
  sms!: boolean;
}

export class NotificationPreferencesDto {
  @ApiProperty({
    example: true,
    description: 'Email when salary arrives in your salary account.',
  })
  salaryReceived!: boolean;

  @ApiProperty({
    example: true,
    description: 'Email summary when a split (automatic or Run Now) finishes.',
  })
  splitSummary!: boolean;

  @ApiProperty({
    example: true,
    description: 'Email receipt for each successful beneficiary transfer.',
  })
  transferReceipt!: boolean;

  @ApiProperty({
    example: true,
    description:
      'Email when a beneficiary transfer fails or is returned by the bank.',
  })
  transferFailed!: boolean;

  @ApiProperty({ type: ChannelPreferencesDto })
  channels!: ChannelPreferencesDto;

  @ApiProperty({
    example: ['email'],
    description: 'Channels PaySplit actually delivers on.',
  })
  deliveredChannels!: string[];

  @ApiProperty({
    example: [
      'Email verification codes',
      'Password reset codes',
      'Password changed',
      'Identity verification result',
      'Sign-up attempt on your email',
    ],
    description:
      'Security and account emails. Always sent; they cannot be turned off.',
  })
  mandatory!: string[];
}

export class UpdateNotificationPreferencesDto {
  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  salaryReceived?: boolean;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  splitSummary?: boolean;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  transferReceipt?: boolean;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  transferFailed?: boolean;

  @ApiPropertyOptional({ example: true, description: 'Email channel switch.' })
  @IsOptional()
  @IsBoolean()
  email?: boolean;

  @ApiPropertyOptional({ example: true, description: 'Stored only.' })
  @IsOptional()
  @IsBoolean()
  push?: boolean;

  @ApiPropertyOptional({ example: false, description: 'Stored only.' })
  @IsOptional()
  @IsBoolean()
  sms?: boolean;
}
