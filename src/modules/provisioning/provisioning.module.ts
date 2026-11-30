import { Module } from '@nestjs/common';
import { HostingModule } from '../hosting/hosting.module';
import { SharedHostingModule } from '../shared-hosting/shared-hosting.module';
import { ProvisioningService } from './provisioning.service';

@Module({
  imports: [HostingModule, SharedHostingModule],
  providers: [ProvisioningService],
  exports: [ProvisioningService],
})
export class ProvisioningModule {}

