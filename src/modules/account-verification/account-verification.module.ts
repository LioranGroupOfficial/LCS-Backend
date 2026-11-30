import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AccountVerificationController } from './account-verification.controller';

@Module({
  imports: [AuthModule, NotificationsModule],
  controllers: [AccountVerificationController],
})
export class AccountVerificationModule {}

