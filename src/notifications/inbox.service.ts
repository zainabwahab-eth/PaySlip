import { Injectable } from '@nestjs/common';
import type { InboxNotification } from '../generated/prisma/client.js';
import { AppException } from '../common/errors/app.exception.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { InboxNotificationDto, InboxStatus } from './inbox.dto.js';

/** The in-app notification feed (filled by NotificationsService.send). */
@Injectable()
export class InboxService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    userId: string,
    status: InboxStatus,
    skip: number,
    take: number,
  ): Promise<{ items: InboxNotificationDto[]; total: number }> {
    const where = {
      userId,
      ...(status !== 'all' && {
        readAt: status === 'read' ? { not: null } : null,
      }),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.inboxNotification.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take,
      }),
      this.prisma.inboxNotification.count({ where }),
    ]);
    return { items: rows.map(toDto), total };
  }

  unreadCount(userId: string): Promise<number> {
    return this.prisma.inboxNotification.count({
      where: { userId, readAt: null },
    });
  }

  /** Idempotent: an already-read item keeps its first read time. */
  async markRead(userId: string, id: string): Promise<InboxNotificationDto> {
    await this.prisma.inboxNotification.updateMany({
      where: { id, userId, readAt: null },
      data: { readAt: new Date() },
    });
    const row = await this.prisma.inboxNotification.findFirst({
      where: { id, userId },
    });
    if (!row) throw AppException.notFound('Notification');
    return toDto(row);
  }

  async markAllRead(userId: string): Promise<number> {
    const res = await this.prisma.inboxNotification.updateMany({
      where: { userId, readAt: null },
      data: { readAt: new Date() },
    });
    return res.count;
  }
}

function toDto(n: InboxNotification): InboxNotificationDto {
  return {
    id: n.id,
    type: n.type,
    title: n.title,
    body: n.body,
    targetType: n.targetType,
    targetId: n.targetId,
    read: n.readAt !== null,
    readAt: n.readAt,
    createdAt: n.createdAt,
  };
}
