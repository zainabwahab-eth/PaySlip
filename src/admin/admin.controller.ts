import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Roles } from '../auth/decorators.js';
import type { AuthUser } from '../auth/decorators.js';
import {
  ApiErrorResponses,
  ApiOkEnvelope,
} from '../common/dto/envelope.dto.js';
import { Paginated } from '../common/interceptors/envelope.interceptor.js';
import { ReqMeta } from '../common/request-meta.js';
import type { RequestMeta } from '../common/request-meta.js';
import { SplitExecutionDetailDto } from '../split-engine/split.dto.js';
import { TransactionQueryService } from '../transactions/transaction-query.service.js';
import {
  TransactionDto,
  TransactionListQueryDto,
} from '../transactions/transaction.dto.js';
import { UserDto } from '../users/user.dto.js';
import { AdminProfileService } from './admin-profile.service.js';
import { AdminUsersService } from './admin-users.service.js';
import { ReconciliationService } from './reconciliation.service.js';
import {
  ReconciliationDto,
  ReconciliationQueryDto,
} from './reconciliation.dto.js';
import {
  AdminOverviewDto,
  AdminUserDetailDto,
  AdminUserDto,
  AdminUserListQueryDto,
  SalaryTransactionDetailDto,
  SalaryTransactionDto,
  SalaryTransactionQueryDto,
  UpdateAdminProfileDto,
} from './admin.dto.js';

const uuid = new ParseUUIDPipe({ version: '4' });

@ApiTags('Admin')
@ApiBearerAuth('access-token')
@Roles('ADMIN')
@Controller('admin')
export class AdminController {
  constructor(
    private readonly users: AdminUsersService,
    private readonly profile: AdminProfileService,
    private readonly reconciliation: ReconciliationService,
    private readonly transactions: TransactionQueryService,
  ) {}

  @Patch('me')
  @ApiOperation({
    summary: 'Update your admin profile',
    description:
      'First name, last name and phone (Nigerian mobile, stored as E.164). Send only the fields to change. ' +
      'Email and password are not changed here.',
  })
  @ApiOkEnvelope(UserDto)
  @ApiErrorResponses(400, 401, 403)
  updateMe(
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateAdminProfileDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<UserDto> {
    return this.profile.update(user.id, dto, meta);
  }

  @Get('overview')
  @ApiOperation({
    summary: 'Admin dashboard counts',
    description:
      'Customers, verified customers, customers eligible for a test pay-in, confirmed customer salary and admin ' +
      'test salary (kept apart), salary payment and pay-in counts. Amounts in kobo.',
  })
  @ApiOkEnvelope(AdminOverviewDto)
  @ApiErrorResponses(401, 403)
  overview(): Promise<AdminOverviewDto> {
    return this.users.overview();
  }

  @Get('users')
  @ApiOperation({
    summary: 'Customers',
    description:
      'Search by name, email or phone (`q`), filter by KYC status or pay-in eligibility. Each row says whether a ' +
      'test pay-in can be sent and, if not, why.',
  })
  @ApiOkEnvelope(AdminUserDto, { isArray: true })
  @ApiErrorResponses(400, 401, 403)
  async listUsers(
    @Query() q: AdminUserListQueryDto,
  ): Promise<Paginated<AdminUserDto>> {
    const { items, total } = await this.users.listUsers(q);
    return new Paginated(items, { page: q.page, limit: q.limit, total });
  }

  @Get('users/:id')
  @ApiOperation({
    summary: 'One customer',
    description:
      'Profile, KYC, salary account (masked), balances, recent salary payments, wallets, beneficiaries (masked), ' +
      'split rules and recent splits. The view is recorded in the audit log.',
  })
  @ApiOkEnvelope(AdminUserDetailDto)
  @ApiErrorResponses(400, 401, 403, 404)
  userDetail(
    @CurrentUser() admin: AuthUser,
    @Param('id', uuid) id: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<AdminUserDetailDto> {
    return this.users.userDetail(admin.id, id, meta);
  }

  @Get('users/:id/transactions')
  @ApiOperation({
    summary: "One customer's transactions",
    description:
      "The customer's full history, newest first (the Financial Activity and All Wallet Activity tabs), with the " +
      'same filters as `GET /transactions`: type, status, direction, walletId, beneficiaryId, from/to and `q`.',
  })
  @ApiOkEnvelope(TransactionDto, { isArray: true })
  @ApiErrorResponses(400, 401, 403, 404)
  async userTransactions(
    @Param('id', uuid) id: string,
    @Query() q: TransactionListQueryDto,
  ): Promise<Paginated<TransactionDto>> {
    await this.users.assertCustomer(id);
    const { items, total } = await this.transactions.list(id, q);
    return new Paginated(items, { page: q.page, limit: q.limit, total });
  }

  @Get('salary-transactions')
  @ApiOperation({
    summary: 'Salary payments across customers',
    description:
      'Every confirmed salary credit, newest first. Filter by customer, status, source (`EMPLOYER` or `ADMIN`), ' +
      'test flag and Lagos date range (`from`/`to`, YYYY-MM-DD); `q` matches reference, sender or customer.',
  })
  @ApiOkEnvelope(SalaryTransactionDto, { isArray: true })
  @ApiErrorResponses(400, 401, 403)
  async listSalaryTransactions(
    @Query() q: SalaryTransactionQueryDto,
  ): Promise<Paginated<SalaryTransactionDto>> {
    const { items, total } = await this.users.listSalaryTransactions(q);
    return new Paginated(items, { page: q.page, limit: q.limit, total });
  }

  @Get('salary-transactions/:id')
  @ApiOperation({
    summary: 'One salary payment and its split',
    description:
      'The payment, the customer, the pay-in that created it (if any) and the automatic split, allocation by ' +
      'allocation.',
  })
  @ApiOkEnvelope(SalaryTransactionDetailDto)
  @ApiErrorResponses(400, 401, 403, 404)
  salaryTransaction(
    @Param('id', uuid) id: string,
  ): Promise<SalaryTransactionDetailDto> {
    return this.users.salaryTransaction(id);
  }

  @Get('executions/:id')
  @ApiOperation({
    summary: 'One split, any customer',
    description:
      'A split with each allocation and, for beneficiaries, the transfer.',
  })
  @ApiOkEnvelope(SplitExecutionDetailDto)
  @ApiErrorResponses(400, 401, 403, 404)
  execution(@Param('id', uuid) id: string): Promise<SplitExecutionDetailDto> {
    return this.users.execution(id);
  }

  @Get('reconciliation')
  @ApiOperation({
    summary: 'Reconcile the ledger with HePaid (read-only)',
    description:
      'Checks that every posting sums to 0, that cached balances equal their entries, and that customer balances ' +
      'equal −PROVIDER_CLEARING. Then, for each active salary account, compares the ledger (salary + wallets + ' +
      'held for transfers) with the real HePaid wallet balance (available + in transit, read by our own wallet ' +
      'reference), and the sum of those wallets with −PROVIDER_CLEARING. `IN_FLIGHT` differences are explained by ' +
      'transfers the bank has not settled yet. Nothing is corrected automatically. Amounts in kobo.',
  })
  @ApiOkEnvelope(ReconciliationDto)
  @ApiErrorResponses(400, 401, 403)
  reconcile(@Query() q: ReconciliationQueryDto): Promise<ReconciliationDto> {
    return this.reconciliation.run(q.userId);
  }
}
