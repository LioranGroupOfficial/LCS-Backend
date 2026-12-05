import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { BillingModule } from '../billing/billing.module';
import { ControlPlaneModule } from '../control-plane/control-plane.module';
import { HostingModule } from '../hosting/hosting.module';
import { ProvisioningModule } from '../provisioning/provisioning.module';
import { SharedHostingModule } from '../shared-hosting/shared-hosting.module';
import { AdminDatabasesController } from './admin-databases.controller';
import { AdminBillingController } from './admin-billing.controller';
import { InvoicesModule } from '../invoices/invoices.module';
import { JobsModule } from '../../jobs/jobs.module';
import { AdminHostingController } from './admin-hosting.controller';
import { AdminInstancesController } from './admin-instances.controller';
import { AdminSharedHostingController } from './admin-shared-hosting.controller';
import { AdminAuditController } from './admin-audit.controller';
import { AdminCustomersController } from './admin-customers.controller';
import { AdminPoliciesController } from './admin-policies.controller';

@Module({
  imports: [AuthModule, BillingModule, ControlPlaneModule, HostingModule, ProvisioningModule, SharedHostingModule, InvoicesModule, JobsModule],
  controllers: [AdminDatabasesController, AdminBillingController, AdminHostingController, AdminInstancesController, AdminSharedHostingController, AdminAuditController, AdminCustomersController, AdminPoliciesController],
})
export class AdminModule {}

