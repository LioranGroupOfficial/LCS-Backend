import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { createRequestPerformanceContext, runWithRequestPerformanceContext } from '../../database/performance';
import { StructuredLogger } from '../logging/structured-logger.service';

@Injectable()
export class RequestPerformanceMiddleware implements NestMiddleware {
  constructor(private readonly logger: StructuredLogger) {}

  use(req: Request, res: Response, next: NextFunction): void {
    const context = createRequestPerformanceContext();
    const startedAt = Date.now();
    res.once('finish', () => {
      const durationMs = Date.now() - startedAt;
      const configuredThreshold = Number(process.env.SLOW_REQUEST_LOG_MS || 500);
      const thresholdMs = Number.isFinite(configuredThreshold) && configuredThreshold > 0 ? configuredThreshold : 500;
      if (durationMs < thresholdMs && context.databaseOperationCount < 6) return;

      this.logger.log({
        event: 'request_performance',
        requestId: req.correlationId,
        method: req.method,
        route: req.route?.path || req.path,
        statusCode: res.statusCode,
        durationMs,
        databaseOperationCount: context.databaseOperationCount,
        databaseDurationMs: context.databaseDurationMs,
        slowQueryCategories: Array.from(context.slowQueryCategories).slice(0, 10),
      }, 'RequestPerformance');
    });

    runWithRequestPerformanceContext(context, next);
  }
}
