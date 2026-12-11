import { Module } from '@nestjs/common';
import { SplitEngineModule } from '../split-engine/split-engine.module.js';
import { SplitRulesController } from './split-rules.controller.js';
import { SplitRulesService } from './split-rules.service.js';

@Module({
  imports: [SplitEngineModule],
  controllers: [SplitRulesController],
  providers: [SplitRulesService],
  exports: [SplitRulesService],
})
export class SplitRulesModule {}
