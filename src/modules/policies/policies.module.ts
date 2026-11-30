import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { PoliciesService } from './policies.service';

@Module({
  imports: [DatabaseModule],
  providers: [PoliciesService],
  exports: [PoliciesService],
})
export class PoliciesModule {}

