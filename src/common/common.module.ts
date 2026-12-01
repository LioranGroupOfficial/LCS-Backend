import { Global, Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { AuditService } from './audit/audit.service';
import { CryptoService } from './crypto/crypto.service';
import { StructuredLogger } from './logging/structured-logger.service';
import { RateLimitService } from './guards/rate-limit.service';
import { GlobalRateLimitMiddleware } from './http/global-rate-limit.middleware';

@Global()
@Module({
  imports: [DatabaseModule],
  providers: [AuditService, CryptoService, StructuredLogger, RateLimitService, GlobalRateLimitMiddleware],
  exports: [AuditService, CryptoService, StructuredLogger, RateLimitService],
})
export class CommonModule {}

