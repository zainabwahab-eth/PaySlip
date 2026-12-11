import { Module } from '@nestjs/common';
import { SalaryAccountController } from './salary-account.controller.js';
import { SalaryAccountService } from './salary-account.service.js';

@Module({
  controllers: [SalaryAccountController],
  providers: [SalaryAccountService],
  exports: [SalaryAccountService],
})
export class SalaryAccountModule {}
