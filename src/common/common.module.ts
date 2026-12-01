import { Global, Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { AuditService } from './audit/audit.service';
import { CryptoService } from './crypto/crypto.service';
import { StructuredLogger } from './logging/structured-logger.service';
import { RateLimitService } from './guards/rate-limit.service';
import { GlobalRateLimitMiddleware } from './http/global-rate-limit.middleware';
import { RequestPerformanceMiddleware } from './http/request-performance.middleware';

@Global()
@Module({
  imports: [DatabaseModule],
  providers: [AuditService, CryptoService, StructuredLogger, RateLimitService, GlobalRateLimitMiddleware, RequestPerformanceMiddleware],
  exports: [AuditService, CryptoService, StructuredLogger, RateLimitService, RequestPerformanceMiddleware],
})
export class CommonModule {}

