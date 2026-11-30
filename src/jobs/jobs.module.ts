import { Module } from '@nestjs/common';
import { BillingModule } from '../modules/billing/billing.module';
import { NotificationsModule } from '../modules/notifications/notifications.module';
import { MonthlyBillingJob } from './monthly-billing.job';

@Module({
  imports: [BillingModule, NotificationsModule],
  providers: [MonthlyBillingJob],
  exports: [MonthlyBillingJob],
})
export class JobsModule {}

