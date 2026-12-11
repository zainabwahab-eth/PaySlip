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
import { Idempotent } from '../common/idempotency/idempotency.interceptor.js';
import { ReqMeta } from '../common/request-meta.js';
import type { RequestMeta } from '../common/request-meta.js';
import {
  CreateWalletDto,
  MoveToSalaryDto,
  UpdateWalletDto,
  WalletDetailDto,
  WalletDto,
  WalletListQueryDto,
  WalletMoveDto,
} from './wallet.dto.js';
import { WalletsService } from './wallets.service.js';

const uuid = new ParseUUIDPipe({ version: '4' });

@ApiTags('Wallets')
@ApiBearerAuth('access-token')
@Controller('wallets')
export class WalletsController {
  constructor(
    private readonly wallets: WalletsService,
    private readonly transactions: TransactionQueryService,
  ) {}

  @Post()
  @ApiOperation({
    summary: 'Create a wallet',
    description:
      'A wallet is a named portion of your salary account (Savings, Rent, …). It starts at ₦0 and receives money only ' +
      'through split rules. Amounts are integer kobo. Any verified email can create wallets (no KYC needed).',
  })
  @ApiOkEnvelope(WalletDto, { status: 201 })
  @ApiErrorResponses(400, 401, 403)
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateWalletDto,
  ): Promise<WalletDto> {
    return this.wallets.create(user.id, dto);
  }

  @Get()
  @ApiOperation({
    summary: 'List my wallets',
    description:
      'Oldest first, with balance, target progress and linked rule. `?status=archived` lists archived wallets.',
  })
  @ApiOkEnvelope(WalletDto, { isArray: true })
  @ApiErrorResponses(400, 401, 403)
  async list(
    @CurrentUser() user: AuthUser,
    @Query() q: WalletListQueryDto,
  ): Promise<Paginated<WalletDto>> {
    const { items, total } = await this.wallets.list(
      user.id,
      q.status,
      q.skip,
      q.limit,
    );
    return new Paginated(items, { page: q.page, limit: q.limit, total });
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Wallet details',
    description:
      'Balance, target progress, total allocated, total moved back to salary, pending amount, linked rule and the ' +
      '10 most recent movements.',
  })
  @ApiOkEnvelope(WalletDetailDto)
  @ApiErrorResponses(400, 401, 403, 404)
  detail(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<WalletDetailDto> {
    return this.wallets.detail(user.id, id);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Update a wallet',
    description:
      'Name, category, description and target. Send `targetAmount: null` to remove the target.',
  })
  @ApiOkEnvelope(WalletDto)
  @ApiErrorResponses(400, 401, 403, 404)
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body() dto: UpdateWalletDto,
  ): Promise<WalletDto> {
    return this.wallets.update(user.id, id, dto);
  }

  @Get(':id/activity')
  @ApiOperation({
    summary: 'Wallet activity',
    description:
      'Every movement into or out of this wallet, newest first, paged. `flow=moneyIn` (allocations) or ' +
      '`flow=moneyOut` (moves back to salary), and `q` to search. Archived wallets keep their activity.',
  })
  @ApiOkEnvelope(TransactionDto, { isArray: true })
  @ApiErrorResponses(400, 401, 403, 404)
  async activity(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Query() q: ActivityQueryDto,
  ): Promise<Paginated<TransactionDto>> {
    await this.wallets.findOwned(user.id, id);
    const { items, total } = await this.transactions.list(
      user.id,
      activityToListQuery(q, { walletId: id }),
    );
    return new Paginated(items, { page: q.page, limit: q.limit, total });
  }

  @Post(':id/move-to-salary')
  @Idempotent()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Move money back to the salary balance',
    description:
      'The "Move" action: takes money out of a wallet and returns it to your unallocated salary balance, where ' +
      'Run Now or the next split can use it. Nothing is sent to a bank (both are part of your one salary ' +
      'account), so it completes at once and creates a `WALLET_TO_SALARY` transaction. Needs an ' +
      '`Idempotency-Key`. More than the wallet holds answers `422 insufficient_funds` with `details.available`.',
  })
  @ApiOkEnvelope(WalletMoveDto)
  @ApiErrorResponses(400, 401, 403, 404, 422)
  moveToSalary(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body() dto: MoveToSalaryDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<WalletMoveDto> {
    return this.wallets.moveToSalary(user.id, id, dto, meta);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Archive a wallet',
    description:
      'Only an empty wallet with nothing in progress can be archived; otherwise `409 wallet_not_empty`. ' +
      'Its split rule is deleted with it. History is kept.',
  })
  @ApiErrorResponses(400, 401, 403, 404, 409)
  async archive(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.wallets.archive(user.id, id, meta);
  }
}
