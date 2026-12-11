import {
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../auth/decorators.js';
import { safeEqual } from '../common/crypto/hashing.js';
import { AppException } from '../common/errors/app.exception.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import { AppConfigService } from '../config/app-config.service.js';
import { JobsService, type TickSummary } from './jobs.service.js';

/** Called by Cloud Scheduler every minute. Not part of the public API. */
@ApiExcludeController()
@Public()
@SkipThrottle()
@Controller('internal/cron')
export class CronController {
  constructor(
    private readonly jobs: JobsService,
    private readonly config: AppConfigService,
  ) {}

  @Post('tick')
  @HttpCode(HttpStatus.OK)
  tick(@Headers('x-cron-secret') secret?: string): Promise<TickSummary> {
    if (!secret || !safeEqual(secret, this.config.get('CRON_SECRET'))) {
      throw new AppException(
        ErrorCode.UNAUTHORIZED,
        'Invalid cron secret.',
        HttpStatus.UNAUTHORIZED,
      );
    }
    return this.jobs.tick();
  }
}
