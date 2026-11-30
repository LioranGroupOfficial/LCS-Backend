import { Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { connectToDatabase, Notification } from '../../database';
import { SessionAuthGuard } from '../../common/guards/auth.guards';
import { NotificationsService } from './notifications.service';

@Controller('api/customer/notifications')
@UseGuards(SessionAuthGuard)
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}
  @Get() async list(@Req() req: Request) { await connectToDatabase(); return { notifications: await Notification.find({ userId: req.authUser!.userId }).sort({ createdAt: -1 }).limit(30).lean() }; }
  @Post() async markAllRead(@Req() req: Request) { await this.notificationsService.markAllRead(req.authUser!.userId); return { success: true }; }
  @Get('unread-count') async unread(@Req() req: Request) { return { count: await this.notificationsService.getUnreadCount(req.authUser!.userId) }; }
}
