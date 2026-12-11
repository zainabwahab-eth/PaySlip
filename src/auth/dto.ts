import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  registerDecorator,
  ValidationArguments,
  ValidationOptions,
} from 'class-validator';
import { PASSWORD_PATTERN, PASSWORD_RULES } from './password.js';

/** Fails unless the property equals another property of the same object. */
function MatchesProperty(property: string, options?: ValidationOptions) {
  return (object: object, propertyName: string) =>
    registerDecorator({
      name: 'matchesProperty',
      target: object.constructor,
      propertyName,
      constraints: [property],
      options: {
        message: `${propertyName} must match ${property}`,
        ...options,
      },
      validator: {
        validate(value: unknown, args: ValidationArguments) {
          return (
            value ===
            (args.object as Record<string, unknown>)[
              args.constraints[0] as string
            ]
          );
        },
      },
    });
}

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

class EmailField {
  @ApiProperty({ example: 'ada.obi@example.com', maxLength: 254 })
  @Transform(trim)
  @IsEmail({}, { message: 'email must be a valid email address' })
  @MaxLength(254)
  email!: string;
}

class PasswordPair extends EmailField {
  @ApiProperty({
    example: 'Sup3rSecret',
    description: PASSWORD_RULES,
    minLength: 8,
    maxLength: 128,
  })
  @IsString()
  @Matches(PASSWORD_PATTERN, { message: `password: ${PASSWORD_RULES}` })
  password!: string;

  @ApiProperty({
    example: 'Sup3rSecret',
    description: 'Must equal `password`.',
  })
  @IsString()
  @MatchesProperty('password')
  confirmPassword!: string;
}

export class SignupDto extends PasswordPair {
  @ApiProperty({ example: 'Ada', maxLength: 100 })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  firstName!: string;

  @ApiProperty({ example: 'Obi', maxLength: 100 })
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  lastName!: string;
}

const CODE_PROPERTY = {
  example: '482913',
  description:
    'The 6-digit code from the email. Valid for 15 minutes, 5 attempts.',
};

export class VerifyEmailDto extends EmailField {
  @ApiProperty(CODE_PROPERTY)
  @Transform(trim)
  @Matches(/^\d{6}$/, { message: 'code must be 6 digits' })
  code!: string;
}

export class EmailOnlyDto extends EmailField {}

export class SigninDto extends EmailField {
  @ApiProperty({ example: 'Sup3rSecret' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  password!: string;
}

export class RefreshDto {
  @ApiProperty({
    example: '0192e0a1-0b6c-7a10-8000-0a1b2c3d4e10.kq3H0v…',
    description:
      'The refresh token from sign-in, email verification or the last refresh.',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  refreshToken!: string;
}

export class ResetPasswordDto extends EmailField {
  @ApiProperty(CODE_PROPERTY)
  @Transform(trim)
  @Matches(/^\d{6}$/, { message: 'code must be 6 digits' })
  code!: string;

  @ApiProperty({ example: 'N3wSecret!', description: PASSWORD_RULES })
  @IsString()
  @Matches(PASSWORD_PATTERN, { message: `newPassword: ${PASSWORD_RULES}` })
  newPassword!: string;

  @ApiProperty({
    example: 'N3wSecret!',
    description: 'Must equal `newPassword`.',
  })
  @IsString()
  @MatchesProperty('newPassword')
  confirmPassword!: string;
}

// ---------------------------------------------------------------- responses

export class SessionTokensDto {
  @ApiProperty({
    example: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9…',
    description: 'Send as `Authorization: Bearer <accessToken>`.',
  })
  accessToken!: string;

  @ApiProperty({
    example: 900,
    description: 'Seconds until the access token expires (15 minutes).',
  })
  accessTokenExpiresIn!: number;

  @ApiProperty({
    example: '0192e0a1-0b6c-7a10-8000-0a1b2c3d4e10.kq3H0v…',
    description:
      'Use once with `POST /auth/refresh`; you get a new one each time. Reusing an old one ends the session.',
  })
  refreshToken!: string;

  @ApiProperty({ example: '2026-12-18T09:30:00.000Z' })
  refreshTokenExpiresAt!: string;

  @ApiProperty({ example: 'Bearer' })
  tokenType!: 'Bearer';
}

export class MessageDto {
  @ApiProperty({
    example:
      'If this email can be used, we have sent a 6-digit verification code to it.',
  })
  message!: string;

  @ApiProperty({
    example: 'verify_email',
    description: 'What the client should show next.',
    enum: ['verify_email', 'reset_password', 'signin'],
  })
  nextStep!: 'verify_email' | 'reset_password' | 'signin';
}

export class ChangePasswordDto {
  @ApiProperty({ example: 'Sup3rSecret', maxLength: 128 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  currentPassword!: string;

  @ApiProperty({
    example: 'N3wSecretPass',
    description: `${PASSWORD_RULES} Must differ from the current password.`,
    minLength: 8,
    maxLength: 128,
  })
  @IsString()
  @Matches(PASSWORD_PATTERN, { message: `newPassword: ${PASSWORD_RULES}` })
  newPassword!: string;

  @ApiPropertyOptional({
    example: 'N3wSecretPass',
    description:
      'Optional (the design has no confirm field). When sent, must equal `newPassword`.',
  })
  @IsOptional()
  @IsString()
  @MatchesProperty('newPassword')
  confirmPassword?: string;
}

export class DeviceSessionDto {
  @ApiProperty({
    example: '3f2b1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
    description: 'Pass to `DELETE /me/sessions/{id}` to sign that device out.',
  })
  id!: string;
  @ApiProperty({
    example: 'Safari on iPhone',
    description:
      'Device name read from the User-Agent at sign-in. Apps that send their own User-Agent (e.g. "PaySplit/1.0 (iPhone XR; iOS 18)") show their own name.',
  })
  device!: string;
  @ApiPropertyOptional({
    example:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    nullable: true,
    type: String,
  })
  userAgent!: string | null;
  @ApiPropertyOptional({
    example: null,
    nullable: true,
    type: String,
    description:
      'Best effort ("Lagos, Nigeria"). Null today: the hosting platform passes no location, and client IPs are not sent to a third-party lookup.',
  })
  location!: string | null;
  @ApiPropertyOptional({
    example: '102.89.34.10',
    nullable: true,
    type: String,
  })
  ip!: string | null;
  @ApiProperty({ example: '2026-12-11T09:30:00.000Z' })
  signedInAt!: Date;
  @ApiProperty({
    example: '2026-12-11T14:05:00.000Z',
    description: 'Last sign-in or token refresh on this device ("Last seen").',
  })
  lastSeenAt!: Date;
  @ApiProperty({ example: '2026-12-18T14:05:00.000Z' })
  expiresAt!: Date;
  @ApiProperty({
    example: true,
    description: 'True for the device making this request.',
  })
  current!: boolean;
}

export class LogoutAllDto {
  @ApiProperty({ example: 'Signed out of 3 devices.' })
  message!: string;
  @ApiProperty({ example: 3 })
  sessionsEnded!: number;
}
