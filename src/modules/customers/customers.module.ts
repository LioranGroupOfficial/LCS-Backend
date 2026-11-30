import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { CustomerAccountController } from './customer-account.controller';
import { CustomerLegalController } from './customer-legal.controller';

@Module({
  imports: [AuthModule, BillingModule, NotificationsModule],
  controllers: [CustomerAccountController, CustomerLegalController],
})
export class CustomersModule {}

