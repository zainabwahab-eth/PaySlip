import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators.js';
import type { AuthUser } from '../auth/decorators.js';
import {
  ApiErrorResponses,
  ApiOkEnvelope,
} from '../common/dto/envelope.dto.js';
import {
  AnalyticsCashFlowDto,
  AnalyticsCashFlowQueryDto,
  AnalyticsRangeDto,
  AnalyticsSummaryDto,
} from './analytics.dto.js';
import { AnalyticsService } from './analytics.service.js';

@ApiTags('Analytics')
@ApiBearerAuth('access-token')
@Controller('analytics')
export class AnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  @Get('cash-flow')
  @ApiOperation({
    summary: 'Cash flow with change vs the previous period',
    description:
      'Per month (default, up to 24) or per day (up to 92): to wallets vs to beneficiaries, salary received, ' +
      'totals, the same totals for the period of equal length just before, and the percent change ("+18% from ' +
      'last month"). From the ledger, Lagos time, kobo. Default range: the last 6 months.',
  })
  @ApiOkEnvelope(AnalyticsCashFlowDto)
  @ApiErrorResponses(400, 401, 403)
  cashFlow(
    @CurrentUser() user: AuthUser,
    @Query() q: AnalyticsCashFlowQueryDto,
  ): Promise<AnalyticsCashFlowDto> {
    return this.analytics.cashFlow(user.id, q);
  }

  @Get('summary')
  @ApiOperation({
    summary: 'Analytics cards',
    description:
      'Total Confirmed Inflow (amount, payments, % settled), Total Funds Distributed (and ratio to inflow), ' +
      'Rule Execution Success (settled, held, skipped, failed, returned) for the range, and Monthly Target ' +
      'Attainment (active rules paid this month; wallets at their target). Default range: the last 6 months, up to 24.',
  })
  @ApiOkEnvelope(AnalyticsSummaryDto)
  @ApiErrorResponses(400, 401, 403)
  summary(
    @CurrentUser() user: AuthUser,
    @Query() q: AnalyticsRangeDto,
  ): Promise<AnalyticsSummaryDto> {
    return this.analytics.summary(user.id, q);
  }
}
