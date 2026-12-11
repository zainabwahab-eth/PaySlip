import { Global, Module } from '@nestjs/common';
import { NotificationsService } from './notifications.service.js';
import { ResendClient } from './resend.client.js';

@Global()
@Module({
  providers: [ResendClient, NotificationsService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
