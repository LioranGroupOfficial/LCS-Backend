import { Module } from '@nestjs/common';
import { BillingModule } from '../modules/billing/billing.module';
import { NotificationsModule } from '../modules/notifications/notifications.module';
import { MonthlyBillingJob } from './monthly-billing.job';
import { RenewalLeaseService } from './renewal-lease.service';
import { RenewalsController } from './renewals.controller';

@Module({
  imports: [BillingModule, NotificationsModule],
  controllers: [RenewalsController],
  providers: [MonthlyBillingJob, RenewalLeaseService],
  exports: [MonthlyBillingJob],
})
export class JobsModule {}

