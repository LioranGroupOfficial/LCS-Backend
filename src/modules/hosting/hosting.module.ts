import { Module } from '@nestjs/common';
import { HostingAllocationService } from './allocation.service';
import { HostingReconciliationService } from './reconciliation.service';
import { ManagedInstanceHealthService } from './managed-instance-health.service';

@Module({
  providers: [HostingAllocationService, HostingReconciliationService, ManagedInstanceHealthService],
  exports: [HostingAllocationService, HostingReconciliationService, ManagedInstanceHealthService],
})
export class HostingModule {}

