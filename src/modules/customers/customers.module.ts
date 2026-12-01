import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { CustomerAccountController } from './customer-account.controller';
import { CustomerLegalController } from './customer-legal.controller';
import { CustomerDashboardController } from './customer-dashboard.controller';
import { CustomerDashboardService } from './customer-dashboard.service';

@Module({
  imports: [AuthModule, BillingModule, NotificationsModule],
  controllers: [CustomerAccountController, CustomerLegalController, CustomerDashboardController],
  providers: [CustomerDashboardService],
})
export class CustomersModule {}

