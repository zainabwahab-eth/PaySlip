import { Global, Module } from '@nestjs/common';
import { CronController } from './cron.controller.js';
import { JobsService } from './jobs.service.js';

@Global()
@Module({
  controllers: [CronController],
  providers: [JobsService],
  exports: [JobsService],
})
export class JobsModule {}
