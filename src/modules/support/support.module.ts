import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { CustomerSupportController, StaffSupportController } from './support.controller';
@Module({ imports: [AuthModule, NotificationsModule], controllers: [CustomerSupportController, StaffSupportController] })
export class SupportModule {}
