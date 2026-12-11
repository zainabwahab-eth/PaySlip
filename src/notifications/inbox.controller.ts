import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators.js';
import type { AuthUser } from '../auth/decorators.js';
import {
  ApiErrorResponses,
  ApiOkEnvelope,
} from '../common/dto/envelope.dto.js';
import { Paginated } from '../common/interceptors/envelope.interceptor.js';
import {
  InboxNotificationDto,
  InboxQueryDto,
  MarkAllReadDto,
  UnreadCountDto,
} from './inbox.dto.js';
import { InboxService } from './inbox.service.js';

const uuid = new ParseUUIDPipe({ version: '4' });

@ApiTags('Notifications')
@ApiBearerAuth('access-token')
@Controller('notifications')
export class InboxController {
  constructor(private readonly inbox: InboxService) {}

  @Get()
  @ApiOperation({
    summary: 'Notification feed',
    description:
      'Newest first. Salary received, split finished, transfer completed, failed or returned, identity ' +
      'verified, and password changed. Items appear even when the matching email is turned off. ' +
      'Filter with `status=read` or `status=unread`.',
  })
  @ApiOkEnvelope(InboxNotificationDto, { isArray: true })
  @ApiErrorResponses(400, 401, 403)
  async list(
    @CurrentUser() user: AuthUser,
    @Query() q: InboxQueryDto,
  ): Promise<Paginated<InboxNotificationDto>> {
    const { items, total } = await this.inbox.list(
      user.id,
      q.status,
      q.skip,
      q.limit,
    );
    return new Paginated(items, { page: q.page, limit: q.limit, total });
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'Unread count (the bell badge)' })
  @ApiOkEnvelope(UnreadCountDto)
  @ApiErrorResponses(401, 403)
  async unreadCount(@CurrentUser() user: AuthUser): Promise<UnreadCountDto> {
    return { unread: await this.inbox.unreadCount(user.id) };
  }

  @Post('read-all')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark every notification read' })
  @ApiOkEnvelope(MarkAllReadDto)
  @ApiErrorResponses(401, 403)
  async readAll(@CurrentUser() user: AuthUser): Promise<MarkAllReadDto> {
    return { updated: await this.inbox.markAllRead(user.id) };
  }

  @Post(':id/read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Mark one notification read',
    description: 'Safe to repeat. Another user’s notification answers 404.',
  })
  @ApiOkEnvelope(InboxNotificationDto)
  @ApiErrorResponses(400, 401, 403, 404)
  markRead(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<InboxNotificationDto> {
    return this.inbox.markRead(user.id, id);
  }
}
