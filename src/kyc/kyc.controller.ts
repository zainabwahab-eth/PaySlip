import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../auth/decorators.js';
import type { AuthUser } from '../auth/decorators.js';
import {
  ApiErrorResponses,
  ApiOkEnvelope,
} from '../common/dto/envelope.dto.js';
import { ReqMeta } from '../common/request-meta.js';
import type { RequestMeta } from '../common/request-meta.js';
import {
  KycStatusDto,
  SubmitIdentityDto,
  SubmitLivenessDto,
} from './kyc.dto.js';
import { KycService } from './kyc.service.js';

const KYC_THROTTLE = { default: { limit: 5, ttl: 60_000 } };

@ApiTags('KYC')
@ApiBearerAuth('access-token')
@Controller('kyc')
export class KycController {
  constructor(private readonly kyc: KycService) {}

  @Get('status')
  @ApiOperation({
    summary: 'Verification status',
    description:
      'Overall status, each step (profile, identity, liveness), the tier it gives, and the `nextStep` to take. ' +
      'Completed steps are never repeated, so the flow can be resumed at any time.',
  })
  @ApiOkEnvelope(KycStatusDto)
  @ApiErrorResponses(401, 403)
  status(@CurrentUser() user: AuthUser): Promise<KycStatusDto> {
    return this.kyc.status(user.id);
  }

  @Post('identity')
  @HttpCode(HttpStatus.OK)
  @Throttle(KYC_THROTTLE)
  @ApiOperation({
    summary: 'Verify NIN or BVN (Nigeria)',
    description:
      'Step 2. Checks the number with the verification partner. On success the user reaches `TIER_1` and the ' +
      'next step is the selfie. Needs a Nigerian profile (`profile_incomplete`, `country_not_supported`). ' +
      'Errors: `identity_not_found` (422), `identity_in_use` (409: already verified on another account), ' +
      '`kyc_step_not_available` (409: already verified), `provider_unavailable` (503, nothing is saved). ' +
      'Sandbox: NIN `70123456789`, BVN `22222222222`; any other number is not found.',
  })
  @ApiOkEnvelope(KycStatusDto)
  @ApiErrorResponses(400, 401, 403, 409, 422, 429, 503)
  identity(
    @CurrentUser() user: AuthUser,
    @Body() dto: SubmitIdentityDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<KycStatusDto> {
    return this.kyc.submitIdentity(user.id, dto.idType, dto.idNumber, meta);
  }

  @Post('liveness')
  @HttpCode(HttpStatus.OK)
  @Throttle(KYC_THROTTLE)
  @ApiOperation({
    summary: 'Selfie liveness and face match',
    description:
      'Step 3. Runs a liveness check on the selfie and matches it to the photo on the ID record. Both must ' +
      'pass PaySplit thresholds. On success KYC is `APPROVED`, the user reaches `TIER_2`, the salary account ' +
      'is created and returned in `salaryAccount`, and a confirmation email is sent. On failure: ' +
      '`liveness_failed` (422) with `reason` and `attemptsRemaining`; after the last attempt the status is ' +
      '`REJECTED`. `invalid_image` (422) does not use an attempt, nor does `provider_unavailable` (503). ' +
      'Note: the Dojah sandbox passes every selfie.',
  })
  @ApiOkEnvelope(KycStatusDto)
  @ApiErrorResponses(400, 401, 403, 409, 413, 422, 429, 503)
  liveness(
    @CurrentUser() user: AuthUser,
    @Body() dto: SubmitLivenessDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<KycStatusDto> {
    return this.kyc.submitLiveness(user.id, dto.selfieImage, meta);
  }
}
