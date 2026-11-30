import { Module } from '@nestjs/common';
import { HostingAllocationService } from './allocation.service';
import { HostingReconciliationService } from './reconciliation.service';

@Module({
  providers: [HostingAllocationService, HostingReconciliationService],
  exports: [HostingAllocationService, HostingReconciliationService],
})
export class HostingModule {}

