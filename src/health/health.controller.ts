import { Controller, Get, HttpStatus } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '../auth/decorators.js';
import {
  ApiErrorResponses,
  ApiOkEnvelope,
} from '../common/dto/envelope.dto.js';
import { AppException } from '../common/errors/app.exception.js';
import { ErrorCode } from '../common/errors/error-codes.js';
import { PrismaService } from '../prisma/prisma.service.js';

export class HealthDto {
  @ApiProperty({ example: 'ok' }) status!: 'ok';
  @ApiProperty({ example: 'up', description: 'Database reachability.' })
  database!: 'up';
  @ApiProperty({ example: 42, description: 'Database round trip in ms.' })
  databaseLatencyMs!: number;
  @ApiProperty({ example: '0.0.1' }) version!: string;
  @ApiProperty({ example: 3600, description: 'Process uptime in seconds.' })
  uptimeSeconds!: number;
  @ApiProperty({ example: '2026-12-11T09:30:00.000Z' }) time!: string;
}

@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @Public()
  @SkipThrottle()
  @ApiOperation({
    summary: 'Service health',
    description:
      'Public. Checks that the API is running and can reach its database. ' +
      'Returns 503 `service_unavailable` when the database cannot be reached.',
  })
  @ApiOkEnvelope(HealthDto)
  @ApiErrorResponses(503)
  async check(): Promise<HealthDto> {
    const started = Date.now();
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      throw new AppException(
        ErrorCode.SERVICE_UNAVAILABLE,
        'Database is unreachable.',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    return {
      status: 'ok',
      database: 'up',
      databaseLatencyMs: Date.now() - started,
      version: process.env.npm_package_version ?? '0.0.1',
      uptimeSeconds: Math.round(process.uptime()),
      time: new Date().toISOString(),
    };
  }
}
