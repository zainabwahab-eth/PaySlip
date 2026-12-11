import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, RequiresTier } from '../auth/decorators.js';
import type { AuthUser } from '../auth/decorators.js';
import {
  ApiErrorResponses,
  ApiOkEnvelope,
} from '../common/dto/envelope.dto.js';
import { Idempotent } from '../common/idempotency/idempotency.interceptor.js';
import { Paginated } from '../common/interceptors/envelope.interceptor.js';
import { ReqMeta } from '../common/request-meta.js';
import type { RequestMeta } from '../common/request-meta.js';
import { ExecutionsService } from './executions.service.js';
import { SplitEngineService } from './split-engine.service.js';
import {
  ExecutionListQueryDto,
  SplitExecutionDetailDto,
  SplitExecutionDto,
  SplitPreviewDto,
  SplitPreviewRequestDto,
} from './split.dto.js';

const uuid = new ParseUUIDPipe({ version: '4' });

@ApiTags('Split')
@ApiBearerAuth('access-token')
@Controller('split')
export class SplitController {
  constructor(
    private readonly engine: SplitEngineService,
    private readonly executions: ExecutionsService,
  ) {}

  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Preview what your active rules would do (moves nothing)',
    description:
      'Runs the split calculation without moving money. `basis: UNALLOCATED` (default) previews Run Now on your ' +
      'unallocated salary; `basis: LAST_SALARY` shows how your rules split your latest confirmed salary (the rules ' +
      'screen header: salary baseline, total allocated, unallocated). Rules run by priority (1 first, ties by ' +
      'creation); percentages are of the base, rounded down to the kobo; a rule that does not fit is skipped, ' +
      'never paid in part, and the next rule is tried. Amounts in kobo.',
  })
  @ApiOkEnvelope(SplitPreviewDto)
  @ApiErrorResponses(400, 401, 403)
  preview(
    @CurrentUser() user: AuthUser,
    @Body() dto: SplitPreviewRequestDto,
  ): Promise<SplitPreviewDto> {
    return this.engine.preview(
      user.id,
      dto.basis,
      undefined,
      dto.includeDrafts,
    );
  }

  @Post('run')
  @RequiresTier('TIER_2')
  @Idempotent()
  @ApiOperation({
    summary: 'Run Now: split your unallocated salary',
    description:
      'Runs your active rules on the salary that is still unallocated (the percentage base is that amount). ' +
      'Needs TIER_2 and an `Idempotency-Key` header: repeating the request with the same key returns the first ' +
      'result and never splits twice. Wallet allocations settle at once; beneficiary transfers start as `PENDING` ' +
      'and settle when the bank confirms. `422 nothing_to_split` when nothing is unallocated, `422 no_active_rules` ' +
      'when no rule is active.',
  })
  @ApiOkEnvelope(SplitExecutionDetailDto, { status: 201 })
  @ApiErrorResponses(400, 401, 403, 409, 422)
  run(
    @CurrentUser() user: AuthUser,
    @ReqMeta() meta: RequestMeta,
  ): Promise<SplitExecutionDetailDto> {
    return this.engine.runManual(user.id, meta);
  }

  @Get('executions')
  @ApiOperation({
    summary: 'Split history',
    description:
      'Your splits, newest first: date, salary amount, totals to wallets and beneficiaries, what was left, and status ' +
      '(`PENDING` while transfers await the bank, then `SUCCESSFUL`, `PARTIALLY_COMPLETED` or `FAILED`).',
  })
  @ApiOkEnvelope(SplitExecutionDto, { isArray: true })
  @ApiErrorResponses(400, 401, 403)
  async list(
    @CurrentUser() user: AuthUser,
    @Query() q: ExecutionListQueryDto,
  ): Promise<Paginated<SplitExecutionDto>> {
    const { items, total } = await this.executions.list(user.id, q);
    return new Paginated(items, { page: q.page, limit: q.limit, total });
  }

  @Get('executions/:id')
  @ApiOperation({
    summary: 'One split, allocation by allocation',
    description:
      'Each rule in run order with a snapshot of the rule as it was, the requested and actual amounts, status, skip ' +
      'reason, transaction reference and, for beneficiaries, the transfer (bank, masked account, status, fee).',
  })
  @ApiOkEnvelope(SplitExecutionDetailDto)
  @ApiErrorResponses(400, 401, 403, 404)
  detail(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<SplitExecutionDetailDto> {
    return this.executions.detail(user.id, id);
  }
}
