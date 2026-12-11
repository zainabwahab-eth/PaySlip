import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators.js';
import type { AuthUser } from '../auth/decorators.js';
import {
  ApiErrorResponses,
  ApiOkEnvelope,
} from '../common/dto/envelope.dto.js';
import { DashboardDto } from './dashboard.dto.js';
import { DashboardService } from './dashboard.service.js';

@ApiTags('Dashboard')
@ApiBearerAuth('access-token')
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get()
  @ApiOperation({
    summary: 'Home screen',
    description:
      'Salary account and balances, this month (salary received, allocated to wallets and beneficiaries, fees), ' +
      'six months of cash flow, the next expected salary date (labelled expected), whether Run Now is possible, ' +
      'the setup checklist, wallets, the latest splits and transactions. Every amount comes from the ledger: ' +
      'moves into wallets are not income, and a transfer counts as sent only once the bank confirms it ' +
      '(until then it is `inTransit`). Amounts in kobo.',
  })
  @ApiOkEnvelope(DashboardDto)
  @ApiErrorResponses(401, 403)
  get(@CurrentUser() user: AuthUser): Promise<DashboardDto> {
    return this.dashboard.get(user.id);
  }
}
