import { Controller, Get, Param, Query, StreamableFile } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators.js';
import type { AuthUser } from '../auth/decorators.js';
import {
  ApiErrorResponses,
  ApiOkEnvelope,
} from '../common/dto/envelope.dto.js';
import { Paginated } from '../common/interceptors/envelope.interceptor.js';
import { renderReceiptPdf } from './receipt-pdf.js';
import { TransactionQueryService } from './transaction-query.service.js';
import {
  ReceiptDto,
  ReceiptQueryDto,
  TransactionDetailDto,
  TransactionDto,
  TransactionListQueryDto,
} from './transaction.dto.js';

const REFERENCE = { name: 'reference', example: 'PS20261211K3F9Q2ZD' };

@ApiTags('Transactions')
@ApiBearerAuth('access-token')
@Controller('transactions')
export class TransactionsController {
  constructor(private readonly query: TransactionQueryService) {}

  @Get()
  @ApiOperation({
    summary: 'Transaction history',
    description:
      'Every movement, newest first: salary in, wallet allocations, beneficiary transfers, fees and returned ' +
      'transfers. Filter by type, status, direction, wallet, beneficiary and date range (Lagos days, inclusive); ' +
      '`q` searches the reference and description. A transfer whose outcome is not known yet stays ' +
      '`PENDING`/`PROCESSING`; it is never shown as failed. Amounts in kobo.',
  })
  @ApiOkEnvelope(TransactionDto, { isArray: true })
  @ApiErrorResponses(400, 401, 403)
  async list(
    @CurrentUser() user: AuthUser,
    @Query() q: TransactionListQueryDto,
  ): Promise<Paginated<TransactionDto>> {
    const { items, total } = await this.query.list(user.id, q);
    return new Paginated(items, { page: q.page, limit: q.limit, total });
  }

  @Get(':reference')
  @ApiParam(REFERENCE)
  @ApiOperation({
    summary: 'One transaction',
    description:
      'Full detail: the split and rule that created it, the provider (settlement) reference, fee, the transfer ' +
      'with bank and masked account, the failure reason in plain words, and what happens next. Another ' +
      "user's reference returns 404.",
  })
  @ApiOkEnvelope(TransactionDetailDto)
  @ApiErrorResponses(401, 403, 404)
  detail(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
  ): Promise<TransactionDetailDto> {
    return this.query.detail(user.id, reference);
  }

  @Get(':reference/receipt')
  @ApiParam(REFERENCE)
  @ApiProduces('application/json', 'application/pdf')
  @ApiOperation({
    summary: 'Receipt for a successful transaction',
    description:
      'JSON by default; `?format=pdf` downloads a PDF. Only for `SUCCESSFUL` transactions: anything else ' +
      'returns `422 receipt_unavailable`.',
  })
  @ApiOkEnvelope(ReceiptDto)
  @ApiErrorResponses(400, 401, 403, 404, 422)
  async receipt(
    @CurrentUser() user: AuthUser,
    @Param('reference') reference: string,
    @Query() q: ReceiptQueryDto,
  ): Promise<ReceiptDto | StreamableFile> {
    const receipt = await this.query.receipt(user.id, reference);
    if (q.format !== 'pdf') return receipt;
    return new StreamableFile(await renderReceiptPdf(receipt), {
      type: 'application/pdf',
      disposition: `attachment; filename="PaySplit-receipt-${receipt.reference}.pdf"`,
    });
  }
}
