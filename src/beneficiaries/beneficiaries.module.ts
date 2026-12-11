import { Module } from '@nestjs/common';
import { BanksService } from './banks.service.js';
import { BeneficiariesController } from './beneficiaries.controller.js';
import { BeneficiariesService } from './beneficiaries.service.js';

@Module({
  controllers: [BeneficiariesController],
  providers: [BanksService, BeneficiariesService],
  exports: [BanksService, BeneficiariesService],
})
export class BeneficiariesModule {}
