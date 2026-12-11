import { Module } from '@nestjs/common';
import { SalaryAccountModule } from '../salary-account/salary-account.module.js';
import { KycController } from './kyc.controller.js';
import { KycService } from './kyc.service.js';

@Module({
  imports: [SalaryAccountModule],
  controllers: [KycController],
  providers: [KycService],
})
export class KycModule {}
