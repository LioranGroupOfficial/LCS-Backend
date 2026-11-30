import { Global, Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { AuditService } from './audit/audit.service';
import { CryptoService } from './crypto/crypto.service';
import { StructuredLogger } from './logging/structured-logger.service';

@Global()
@Module({
  imports: [DatabaseModule],
  providers: [AuditService, CryptoService, StructuredLogger],
  exports: [AuditService, CryptoService, StructuredLogger],
})
export class CommonModule {}

