import { Module } from '@nestjs/common';
import { SplitEngineModule } from '../split-engine/split-engine.module.js';
import { SalaryIntakeJobs } from './salary-intake.jobs.js';
import { SalaryIntakeService } from './salary-intake.service.js';
import { WebhooksController } from './webhooks.controller.js';

@Module({
  imports: [SplitEngineModule],
  controllers: [WebhooksController],
  providers: [SalaryIntakeService, SalaryIntakeJobs],
  exports: [SalaryIntakeService],
})
export class SalaryIntakeModule {}
