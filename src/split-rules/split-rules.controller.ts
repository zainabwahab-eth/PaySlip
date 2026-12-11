import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, RequiresTier } from '../auth/decorators.js';
import { assertTier } from '../auth/guards.js';
import type { AuthUser } from '../auth/decorators.js';
import {
  ApiErrorResponses,
  ApiOkEnvelope,
} from '../common/dto/envelope.dto.js';
import { Paginated } from '../common/interceptors/envelope.interceptor.js';
import { ReqMeta } from '../common/request-meta.js';
import type { RequestMeta } from '../common/request-meta.js';
import {
  ActivateSplitRuleDto,
  CreateSplitRuleDto,
  SplitRuleDetailDto,
  SplitRuleDto,
  SplitRuleListQueryDto,
  UpdateSplitRuleDto,
} from './split-rule.dto.js';
import { SplitEngineService } from '../split-engine/split-engine.service.js';
import { SalaryPartitionDto } from '../split-engine/split.dto.js';
import { SplitRulesService } from './split-rules.service.js';

const uuid = new ParseUUIDPipe({ version: '4' });

@ApiTags('Split rules')
@ApiBearerAuth('access-token')
@Controller('split-rules')
export class SplitRulesController {
  constructor(
    private readonly rules: SplitRulesService,
    private readonly engine: SplitEngineService,
  ) {}

  @Post()
  @ApiOperation({
    summary: 'Create a split rule',
    description:
      'One destination (your wallet or beneficiary), FIXED kobo or PERCENTAGE basis points of the original salary, and ' +
      'a priority 1–10 (1 runs first). Starts as `DRAFT` and moves no money; no KYC needed for drafts. With ' +
      '`activate: true` and `confirm: true` it starts `ACTIVE` instead, which needs `TIER_2` (`403 kyc_required`). ' +
      'A destination can have only one rule: a second create returns `409 rule_exists_for_destination` with `details.ruleId`.',
  })
  @ApiOkEnvelope(SplitRuleDto, { status: 201 })
  @ApiErrorResponses(400, 401, 403, 404, 409)
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateSplitRuleDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<SplitRuleDto> {
    if (dto.activate) assertTier(user, 'TIER_2');
    return this.rules.create(user.id, user.tier, dto, meta);
  }

  @Get()
  @ApiOperation({
    summary: 'List my split rules',
    description:
      'In execution order (priority, then oldest first). Filter with `?status=all|active|paused|draft`. ' +
      '`willRun` and `blockers` say whether each rule will actually run on the next salary.',
  })
  @ApiOkEnvelope(SplitRuleDto, { isArray: true })
  @ApiErrorResponses(400, 401, 403)
  async list(
    @CurrentUser() user: AuthUser,
    @Query() q: SplitRuleListQueryDto,
  ): Promise<Paginated<SplitRuleDto>> {
    const { items, total } = await this.rules.list(
      user.id,
      user.tier,
      q.status,
      q.skip,
      q.limit,
      q.q,
    );
    return new Paginated(items, { page: q.page, limit: q.limit, total });
  }

  @Get('summary')
  @ApiOperation({
    summary: 'Salary partition (rules summary)',
    description:
      'What your active rules take from a month\'s salary: the "Monthly Salary Baseline" (your declared monthly ' +
      'salary, else the last salary received), wallets, beneficiaries, "Total Allocated", the "Spend Account ' +
      'Remainder" / "Total Unallocated", the "% of Salary" and one segment per rule for the progress bar. ' +
      'Uses the same calculation as a real split, so a rule that would not fit shows 0 and its `skipReason`. ' +
      'A plan: it moves nothing. For money actually allocated this month see `allocatedThisMonth` on each rule.',
  })
  @ApiOkEnvelope(SalaryPartitionDto)
  @ApiErrorResponses(401, 403)
  summary(@CurrentUser() user: AuthUser): Promise<SalaryPartitionDto> {
    return this.engine.partition(user.id);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Split rule details',
    description: 'Full configuration, destination and execution history.',
  })
  @ApiOkEnvelope(SplitRuleDetailDto)
  @ApiErrorResponses(400, 401, 403, 404)
  detail(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<SplitRuleDetailDto> {
    return this.rules.detail(user.id, user.tier, id);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Edit a split rule',
    description:
      'Name, method and value, priority. The destination cannot change (delete and create a new rule). Changing the ' +
      'allocation or priority of an ACTIVE rule needs `confirm: true` (`422 confirmation_required` otherwise).',
  })
  @ApiOkEnvelope(SplitRuleDto)
  @ApiErrorResponses(400, 401, 403, 404, 409, 422)
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body() dto: UpdateSplitRuleDto,
  ): Promise<SplitRuleDto> {
    return this.rules.update(user.id, user.tier, id, dto);
  }

  @Post(':id/activate')
  @HttpCode(HttpStatus.OK)
  @RequiresTier('TIER_2')
  @ApiOperation({
    summary: 'Activate a split rule',
    description:
      'Turns a reviewed `DRAFT` into `ACTIVE`, so it runs on your next salary. Requires full verification (`TIER_2`; ' +
      'otherwise `403 kyc_required` with the next step) and `confirm: true`. Activating an active rule is a no-op.',
  })
  @ApiOkEnvelope(SplitRuleDto)
  @ApiErrorResponses(400, 401, 403, 404, 409)
  activate(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body() _dto: ActivateSplitRuleDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<SplitRuleDto> {
    return this.rules.transition(user.id, user.tier, id, 'activate', meta);
  }

  @Post(':id/pause')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Pause a split rule',
    description:
      'An `ACTIVE` rule stops running from the next salary on. Pausing a paused rule is a no-op.',
  })
  @ApiOkEnvelope(SplitRuleDto)
  @ApiErrorResponses(400, 401, 403, 404, 409)
  pause(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<SplitRuleDto> {
    return this.rules.transition(user.id, user.tier, id, 'pause', meta);
  }

  @Post(':id/resume')
  @HttpCode(HttpStatus.OK)
  @RequiresTier('TIER_2')
  @ApiOperation({
    summary: 'Resume a paused split rule',
    description:
      '`PAUSED` → `ACTIVE`. Requires `TIER_2`. Resuming an active rule is a no-op.',
  })
  @ApiOkEnvelope(SplitRuleDto)
  @ApiErrorResponses(400, 401, 403, 404, 409)
  resume(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<SplitRuleDto> {
    return this.rules.transition(user.id, user.tier, id, 'resume', meta);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a split rule',
    description:
      'The rule stops running and disappears from lists; past executions and transactions are kept.',
  })
  @ApiErrorResponses(400, 401, 403, 404)
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.rules.remove(user.id, id, meta);
  }
}
