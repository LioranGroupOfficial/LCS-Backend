import { Module } from '@nestjs/common';
import { ControlPlaneService } from './control-plane.service';
import { SystemDatabaseController } from './system-database.controller';
import { AuthModule } from '../auth/auth.module';

@Module({
  imports: [AuthModule],
  controllers: [SystemDatabaseController],
  providers: [ControlPlaneService],
  exports: [ControlPlaneService],
})
export class ControlPlaneModule {}

