import { Module } from '@nestjs/common';
import { TransfersService } from '../transfers/transfers.service.js';
import { ExecutionsService } from './executions.service.js';
import { SplitController } from './split.controller.js';
import { SplitEngineJobs } from './split-engine.jobs.js';
import { SplitEngineService } from './split-engine.service.js';

@Module({
  controllers: [SplitController],
  providers: [
    ExecutionsService,
    SplitEngineService,
    TransfersService,
    SplitEngineJobs,
  ],
  exports: [ExecutionsService, SplitEngineService, TransfersService],
})
export class SplitEngineModule {}
