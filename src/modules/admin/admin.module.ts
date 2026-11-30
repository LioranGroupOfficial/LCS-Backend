import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';
import { ControlPlaneModule } from '../control-plane/control-plane.module';
import { HostingModule } from '../hosting/hosting.module';
import { ProvisioningModule } from '../provisioning/provisioning.module';
import { SharedHostingModule } from '../shared-hosting/shared-hosting.module';
import { AdminDatabasesController } from './admin-databases.controller';
import { AdminHostingController } from './admin-hosting.controller';
import { AdminInstancesController } from './admin-instances.controller';
import { AdminSharedHostingController } from './admin-shared-hosting.controller';

@Module({
  imports: [AuthModule, BillingModule, ControlPlaneModule, HostingModule, ProvisioningModule, SharedHostingModule],
  controllers: [AdminDatabasesController, AdminHostingController, AdminInstancesController, AdminSharedHostingController],
})
export class AdminModule {}

