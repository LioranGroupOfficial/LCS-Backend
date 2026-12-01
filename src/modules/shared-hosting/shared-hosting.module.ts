import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { HostingModule } from '../hosting/hosting.module';
import { SharedHostingService } from './shared-hosting.service';
import { FreeTierController } from './free-tier.controller';

@Module({
  imports: [AuthModule, HostingModule],
  controllers: [FreeTierController],
  providers: [SharedHostingService],
  exports: [SharedHostingService],
})
export class SharedHostingModule {}

