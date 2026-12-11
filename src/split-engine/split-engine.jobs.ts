import { Injectable, OnModuleInit } from '@nestjs/common';
import { JobsService, JobType } from '../jobs/jobs.service.js';
import { TransfersService } from '../transfers/transfers.service.js';

/** Registers the transfer job handlers with the job runner. */
@Injectable()
export class SplitEngineJobs implements OnModuleInit {
  constructor(
    private readonly jobs: JobsService,
    private readonly transfers: TransfersService,
  ) {}

  onModuleInit(): void {
    this.jobs.register(JobType.EXECUTE_TRANSFER, (p) =>
      this.transfers.execute(String(p.transferId)),
    );
    this.jobs.register(JobType.RECONCILE_TRANSFER, async (p) => {
      if (typeof p.transferId === 'string')
        await this.transfers.reconcile(p.transferId);
      else if (typeof p.reference === 'string')
        await this.transfers.reconcileByReference(p.reference);
    });
    this.jobs.register(JobType.RECONCILE_PENDING_TRANSFERS, async () => {
      await this.transfers.reconcilePending();
    });
  }
}
