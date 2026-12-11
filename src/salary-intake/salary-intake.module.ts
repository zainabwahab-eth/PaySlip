import { Module } from '@nestjs/common';
import { SalaryIntakeJobs } from './salary-intake.jobs.js';
import { SalaryIntakeService } from './salary-intake.service.js';
import { WebhooksController } from './webhooks.controller.js';

@Module({
  controllers: [WebhooksController],
  providers: [SalaryIntakeService, SalaryIntakeJobs],
  exports: [SalaryIntakeService],
})
export class SalaryIntakeModule {}
