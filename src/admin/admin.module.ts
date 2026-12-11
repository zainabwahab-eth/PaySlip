import { Module } from '@nestjs/common';
import { SalaryIntakeModule } from '../salary-intake/salary-intake.module.js';
import { SplitEngineModule } from '../split-engine/split-engine.module.js';
import { AdminProfileService } from './admin-profile.service.js';
import { AdminUsersService } from './admin-users.service.js';
import { AdminController } from './admin.controller.js';
import { PayinsController } from './payins.controller.js';
import { PayinsService } from './payins.service.js';
import { ReconciliationService } from './reconciliation.service.js';

@Module({
  imports: [SplitEngineModule, SalaryIntakeModule],
  controllers: [AdminController, PayinsController],
  providers: [
    AdminUsersService,
    AdminProfileService,
    PayinsService,
    ReconciliationService,
  ],
})
export class AdminModule {}
