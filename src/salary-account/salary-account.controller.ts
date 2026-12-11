import { Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, RequiresTier } from '../auth/decorators.js';
import type { AuthUser } from '../auth/decorators.js';
import {
  ApiErrorResponses,
  ApiOkEnvelope,
} from '../common/dto/envelope.dto.js';
import { SalaryAccountDto } from './salary-account.dto.js';
import {
  SalaryAccountService,
  salaryAccountNotFound,
} from './salary-account.service.js';

@ApiTags('Salary account')
@ApiBearerAuth('access-token')
@RequiresTier('TIER_2')
@Controller('salary-account')
export class SalaryAccountController {
  constructor(private readonly salaryAccounts: SalaryAccountService) {}

  @Get()
  @ApiOperation({
    summary: 'My salary account',
    description:
      'The dedicated account your employer pays your salary into: bank name, account number and account name. ' +
      'Created automatically when identity verification is approved. While `PENDING` it is refreshed from the ' +
      'payment partner on each call; when `FAILED`, `nextStep` says whether to retry. Requires `TIER_2`.',
  })
  @ApiOkEnvelope(SalaryAccountDto)
  @ApiErrorResponses(401, 403, 404)
  async get(@CurrentUser() user: AuthUser): Promise<SalaryAccountDto> {
    const account = await this.salaryAccounts.getForUser(user.id);
    if (!account) throw salaryAccountNotFound();
    return this.salaryAccounts.toDto(account);
  }

  @Post('retry')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Retry salary account setup',
    description:
      'Tries again when setup `FAILED` with a temporary problem, or has been `PENDING` for over a minute. ' +
      'Otherwise `409 salary_account_not_retryable`.',
  })
  @ApiOkEnvelope(SalaryAccountDto)
  @ApiErrorResponses(401, 403, 404, 409, 429)
  async retry(@CurrentUser() user: AuthUser): Promise<SalaryAccountDto> {
    return this.salaryAccounts.toDto(await this.salaryAccounts.retry(user.id));
  }
}
