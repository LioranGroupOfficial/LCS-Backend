import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ProvisioningModule } from '../provisioning/provisioning.module';
import { SharedHostingModule } from '../shared-hosting/shared-hosting.module';
import { InstancesController } from './instances.controller';

@Module({
  imports: [AuthModule, BillingModule, NotificationsModule, ProvisioningModule, SharedHostingModule],
  controllers: [InstancesController],
})
export class InstancesModule {}

