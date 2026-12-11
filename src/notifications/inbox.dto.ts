import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { PageQueryDto } from '../common/dto/page-query.dto.js';

export const INBOX_STATUSES = ['all', 'unread', 'read'] as const;
export type InboxStatus = (typeof INBOX_STATUSES)[number];

export class InboxQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    enum: INBOX_STATUSES,
    default: 'all',
    description: 'The All / Unread / Read tabs.',
  })
  @IsOptional()
  @IsIn(INBOX_STATUSES)
  status: InboxStatus = 'all';
}

export class InboxNotificationDto {
  @ApiProperty({ example: '0b6f5c1e-2d3a-4b5c-8d9e-0f1a2b3c4d5e' })
  id!: string;
  @ApiProperty({
    example: 'TRANSFER_RECEIPT',
    enum: [
      'PASSWORD_CHANGED',
      'KYC_APPROVED',
      'KYC_REJECTED',
      'SALARY_RECEIVED',
      'SPLIT_SUMMARY',
      'TRANSFER_RECEIPT',
      'TRANSFER_FAILED',
      'TRANSFER_REVERSED',
    ],
    description: 'Pick the icon from this.',
  })
  type!: string;
  @ApiProperty({ example: 'Transfer completed' })
  title!: string;
  @ApiProperty({ example: '₦100,000.00 sent to Mum.' })
  body!: string;
  @ApiPropertyOptional({
    enum: ['TRANSACTION', 'SPLIT_EXECUTION'],
    nullable: true,
    example: 'TRANSACTION',
    description:
      'What opens on tap: TRANSACTION → `GET /transactions/{targetId}` (a reference); SPLIT_EXECUTION → `GET /split/executions/{targetId}`.',
  })
  targetType!: string | null;
  @ApiPropertyOptional({
    example: 'PS20261211K3F9Q2ZD',
    nullable: true,
    type: String,
  })
  targetId!: string | null;
  @ApiProperty({ example: false })
  read!: boolean;
  @ApiPropertyOptional({ example: null, nullable: true, type: Date })
  readAt!: Date | null;
  @ApiProperty({ example: '2026-12-11T10:00:00.000Z' })
  createdAt!: Date;
}

export class UnreadCountDto {
  @ApiProperty({ example: 3 })
  unread!: number;
}

export class MarkAllReadDto {
  @ApiProperty({ example: 3, description: 'How many were marked read.' })
  updated!: number;
}
