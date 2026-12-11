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
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../auth/decorators.js';
import type { AuthUser } from '../auth/decorators.js';
import {
  ApiErrorResponses,
  ApiOkEnvelope,
} from '../common/dto/envelope.dto.js';
import { Paginated } from '../common/interceptors/envelope.interceptor.js';
import { TransactionQueryService } from '../transactions/transaction-query.service.js';
import {
  ActivityQueryDto,
  activityToListQuery,
  TransactionDto,
} from '../transactions/transaction.dto.js';
import { ReqMeta } from '../common/request-meta.js';
import type { RequestMeta } from '../common/request-meta.js';
import { BanksService } from './banks.service.js';
import { BeneficiariesService } from './beneficiaries.service.js';
import {
  BankDto,
  BeneficiaryDetailDto,
  BeneficiaryDto,
  BeneficiaryListQueryDto,
  CreateBeneficiaryDto,
  ResolveAccountDto,
  ResolvedAccountDto,
  UpdateBeneficiaryDto,
} from './beneficiary.dto.js';

const uuid = new ParseUUIDPipe({ version: '4' });
/** Name enquiries reach the bank (and may cost money), so they are rate limited (per client IP, like every throttle here). */
const LOOKUP_LIMIT = { default: { limit: 10, ttl: 60_000 } };

@ApiTags('Beneficiaries')
@ApiBearerAuth('access-token')
@Controller()
export class BeneficiariesController {
  constructor(
    private readonly banks: BanksService,
    private readonly beneficiaries: BeneficiariesService,
    private readonly transactions: TransactionQueryService,
  ) {}

  @Get('banks')
  @ApiOperation({
    summary: 'Supported banks',
    description:
      'Banks a beneficiary can use, with the `code` to send. From the payment partner, cached for a day.',
  })
  @ApiOkEnvelope(BankDto, { isArray: true })
  @ApiErrorResponses(401, 403, 503)
  list(): Promise<BankDto[]> {
    return this.banks.list();
  }

  @Post('beneficiaries/resolve')
  @HttpCode(HttpStatus.OK)
  @Throttle(LOOKUP_LIMIT)
  @ApiOperation({
    summary: 'Look up an account name',
    description:
      'Asks the bank for the name on an account, to show for confirmation before saving. ' +
      '`422 account_not_resolved` when no account matches; `422 bank_not_supported` for an unknown bank code. ' +
      '**Sandbox:** only Sterling (`232`) `0068687503` resolves.',
  })
  @ApiOkEnvelope(ResolvedAccountDto)
  @ApiErrorResponses(400, 401, 403, 422, 429, 503)
  resolve(@Body() dto: ResolveAccountDto): Promise<ResolvedAccountDto> {
    return this.banks.resolve(dto.bankCode, dto.accountNumber).then((a) => ({
      bankCode: a.bankCode,
      bankName: a.bankName,
      accountNumber: a.accountNumber,
      accountName: a.accountName,
    }));
  }

  @Post('beneficiaries')
  @Throttle(LOOKUP_LIMIT)
  @ApiOperation({
    summary: 'Add a beneficiary',
    description:
      'Checks the account with the bank and saves the name the bank returns; an account that does not resolve is ' +
      'refused (`422 account_not_resolved`). Several beneficiaries may share one account. Does not send money. ' +
      '**Sandbox:** use Sterling (`232`) `0068687503`, the only account that resolves.',
  })
  @ApiOkEnvelope(BeneficiaryDto, { status: 201 })
  @ApiErrorResponses(400, 401, 403, 422, 429, 503)
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateBeneficiaryDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<BeneficiaryDto> {
    return this.beneficiaries.create(user.id, dto, meta);
  }

  @Get('beneficiaries')
  @ApiOperation({
    summary: 'List my beneficiaries',
    description: 'By name. Account numbers are masked.',
  })
  @ApiOkEnvelope(BeneficiaryDto, { isArray: true })
  @ApiErrorResponses(400, 401, 403)
  async findAll(
    @CurrentUser() user: AuthUser,
    @Query() q: BeneficiaryListQueryDto,
  ): Promise<Paginated<BeneficiaryDto>> {
    const { items, total } = await this.beneficiaries.list(
      user.id,
      q.skip,
      q.limit,
    );
    return new Paginated(items, { page: q.page, limit: q.limit, total });
  }

  @Get('beneficiaries/:id')
  @ApiOperation({
    summary: 'Beneficiary details',
    description:
      'Masked account, linked rule, total sent and the 10 most recent transfers.',
  })
  @ApiOkEnvelope(BeneficiaryDetailDto)
  @ApiErrorResponses(400, 401, 403, 404)
  detail(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<BeneficiaryDetailDto> {
    return this.beneficiaries.detail(user.id, id);
  }

  @Get('beneficiaries/:id/transfers')
  @ApiOperation({
    summary: 'Transfer history for a beneficiary',
    description:
      'Every transfer to this beneficiary (with its fee) and any the bank returned, newest first, paged. ' +
      '`flow=moneyOut` (sent) or `flow=moneyIn` (returned), and `q` to search.',
  })
  @ApiOkEnvelope(TransactionDto, { isArray: true })
  @ApiErrorResponses(400, 401, 403, 404)
  async transfers(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Query() q: ActivityQueryDto,
  ): Promise<Paginated<TransactionDto>> {
    await this.beneficiaries.findOwned(user.id, id);
    const { items, total } = await this.transactions.list(
      user.id,
      activityToListQuery(q, { beneficiaryId: id }),
    );
    return new Paginated(items, { page: q.page, limit: q.limit, total });
  }

  @Patch('beneficiaries/:id')
  @Throttle(LOOKUP_LIMIT)
  @ApiOperation({
    summary: 'Update a beneficiary',
    description:
      'Name, category and narration change directly. Changing `bankCode`/`accountNumber` (send both) re-checks the ' +
      'account with the bank, and is refused while a transfer is in progress (`409 beneficiary_has_pending_transfers`).',
  })
  @ApiOkEnvelope(BeneficiaryDto)
  @ApiErrorResponses(400, 401, 403, 404, 409, 422, 429, 503)
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body() dto: UpdateBeneficiaryDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<BeneficiaryDto> {
    return this.beneficiaries.update(user.id, id, dto, meta);
  }

  @Delete('beneficiaries/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove a beneficiary',
    description:
      'Hides it and deletes its split rule; past transfers keep their history. Refused while a transfer is in ' +
      'progress (`409 beneficiary_has_pending_transfers`).',
  })
  @ApiErrorResponses(400, 401, 403, 404, 409)
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.beneficiaries.remove(user.id, id, meta);
  }
}
