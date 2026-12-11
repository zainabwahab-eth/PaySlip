import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles } from '../auth/decorators.js';
import type { AuthUser } from '../auth/decorators.js';
import {
  ApiErrorResponses,
  ApiOkEnvelope,
} from '../common/dto/envelope.dto.js';
import { Idempotent } from '../common/idempotency/idempotency.interceptor.js';
import { Paginated } from '../common/interceptors/envelope.interceptor.js';
import { ReqMeta } from '../common/request-meta.js';
import type { RequestMeta } from '../common/request-meta.js';
import {
  CreatePayinDto,
  PayinListQueryDto,
  PayinPreviewDto,
  PayinPreviewQueryDto,
  PayinRunDetailDto,
  PayinRunDto,
} from './admin.dto.js';
import { PayinsService } from './payins.service.js';

const uuid = new ParseUUIDPipe({ version: '4' });

@ApiTags('Admin: test pay-ins')
@ApiBearerAuth('access-token')
@Roles('ADMIN')
@Controller('admin/payins')
export class PayinsController {
  constructor(private readonly payins: PayinsService) {}

  @Get('preview')
  @ApiOperation({
    summary: 'Preview a test pay-in (moves nothing)',
    description:
      'Whether the customer can receive a test pay-in and, if not, why; and how their active rules would split ' +
      '`amount` (kobo; defaults to their last salary). `willSplit` is false when an automatic split already ran ' +
      'this pay cycle or no rule is active: the money would then stay unallocated.',
  })
  @ApiOkEnvelope(PayinPreviewDto)
  @ApiErrorResponses(400, 401, 403, 404)
  preview(@Query() q: PayinPreviewQueryDto): Promise<PayinPreviewDto> {
    return this.payins.preview(q.userId, q.amount);
  }

  @Post()
  @Idempotent()
  @ApiOperation({
    summary: 'Send a test salary to a customer',
    description:
      "Credits the customer's salary account from the PaySplit organisation balance in the HePaid sandbox. The " +
      'credit then goes through the same path as an employer salary: detected, recorded in the ledger as test ' +
      'salary (source `ADMIN`), emailed, and split by the active rules. Needs an `Idempotency-Key` header; ' +
      'repeating with the same key returns the same pay-in and never credits twice. `422 payin_not_eligible` ' +
      '(with `details.reason`) when the customer is not verified or has no active salary account; ' +
      '`422 payin_rejected` when HePaid refuses the credit; `503 provider_unavailable` when HePaid did not answer: ' +
      'retry with the same key. `status` never reports success before the credit is confirmed.',
  })
  @ApiOkEnvelope(PayinRunDetailDto, { status: 201 })
  @ApiErrorResponses(400, 401, 403, 404, 409, 422, 503)
  create(
    @CurrentUser() admin: AuthUser,
    @Headers('idempotency-key') key: string,
    @Body() dto: CreatePayinDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<PayinRunDetailDto> {
    return this.payins.create(admin.id, key, dto, meta);
  }

  @Get()
  @ApiOperation({
    summary: 'Test pay-ins',
    description: 'Newest first, filterable by customer and pay-in status.',
  })
  @ApiOkEnvelope(PayinRunDto, { isArray: true })
  @ApiErrorResponses(400, 401, 403)
  async list(@Query() q: PayinListQueryDto): Promise<Paginated<PayinRunDto>> {
    const { items, total } = await this.payins.list(q);
    return new Paginated(items, { page: q.page, limit: q.limit, total });
  }

  @Get(':id')
  @ApiOperation({
    summary: 'One test pay-in',
    description:
      'Provider status, the salary payment it created, the overall status and the split it triggered, or why it ' +
      'was not split.',
  })
  @ApiOkEnvelope(PayinRunDetailDto)
  @ApiErrorResponses(400, 401, 403, 404)
  detail(@Param('id', uuid) id: string): Promise<PayinRunDetailDto> {
    return this.payins.detail(id);
  }
}
