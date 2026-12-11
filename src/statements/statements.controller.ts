import { Controller, Get, Query, StreamableFile } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators.js';
import type { AuthUser } from '../auth/decorators.js';
import {
  ApiErrorResponses,
  ApiOkEnvelope,
} from '../common/dto/envelope.dto.js';
import { StatementDto, StatementQueryDto } from './statement.dto.js';
import { StatementsService } from './statements.service.js';

@ApiTags('Transactions')
@ApiBearerAuth('access-token')
@Controller('statements')
export class StatementsController {
  constructor(private readonly statements: StatementsService) {}

  @Get()
  @ApiProduces('application/json', 'text/csv')
  @ApiOperation({
    summary: 'Account statement',
    description:
      'Your salary balance (or one wallet with `walletId`) between two Lagos days, from the ledger: opening ' +
      'balance, every entry with its running balance, totals, and closing balance (= opening + credits - ' +
      'debits). A transfer shows as money held (amount and fee) when it starts; a failed one shows the release ' +
      'back. JSON by default; `format=csv` downloads a CSV with amounts in naira. Period at most 366 days.',
  })
  @ApiOkEnvelope(StatementDto)
  @ApiErrorResponses(400, 401, 403, 404)
  async get(
    @CurrentUser() user: AuthUser,
    @Query() q: StatementQueryDto,
  ): Promise<StatementDto | StreamableFile> {
    const statement = await this.statements.build(user.id, q);
    if (q.format !== 'csv') return statement;
    return new StreamableFile(Buffer.from(this.statements.toCsv(statement)), {
      type: 'text/csv; charset=utf-8',
      disposition: `attachment; filename="PaySplit-statement-${q.from}-to-${q.to}.csv"`,
    });
  }
}
