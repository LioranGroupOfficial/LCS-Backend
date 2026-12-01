import { Controller, Get, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { connectToDatabase, Notification } from '../../database';
import { SessionAuthGuard } from '../../common/guards/auth.guards';
import { NotificationsService } from './notifications.service';
import { pageResult, parsePageParams } from '../../common/http/pagination';

@Controller('api/customer/notifications')
@UseGuards(SessionAuthGuard)
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}
  @Get() async list(@Req() req: Request, @Query() query: Record<string, unknown>) { await connectToDatabase(); const page = parsePageParams(query, 50); const notifications = await Notification.find({ userId: req.authUser!.userId }).select('_id type title body link read createdAt').sort({ createdAt: -1, _id: -1 }).skip(page.skip).limit(page.limit + 1).lean(); const result = pageResult(notifications, page); return { notifications: result.items, pagination: result.pagination }; }
  @Post() async markAllRead(@Req() req: Request) { await this.notificationsService.markAllRead(req.authUser!.userId); return { success: true }; }
  @Get('unread-count') async unread(@Req() req: Request) { return { count: await this.notificationsService.getUnreadCount(req.authUser!.userId) }; }
}
