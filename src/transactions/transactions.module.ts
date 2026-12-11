import { Global, Module } from '@nestjs/common';
import { TransactionQueryService } from './transaction-query.service.js';
import { TransactionsController } from './transactions.controller.js';
import { TransactionsService } from './transactions.service.js';

@Global()
@Module({
  controllers: [TransactionsController],
  providers: [TransactionsService, TransactionQueryService],
  exports: [TransactionsService, TransactionQueryService],
})
export class TransactionsModule {}
