import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { createRequestPerformanceContext, getRequestPerformanceSnapshot, runWithRequestPerformanceContext } from '../../database/performance';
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
      const database = getRequestPerformanceSnapshot();

      this.logger.log({
        event: 'request_performance',
        requestId: req.correlationId,
        method: req.method,
        route: req.route?.path || req.path,
        statusCode: res.statusCode,
        durationMs,
        databaseOperation: database.databaseOperation,
        databaseOperationCount: database.databaseOperationCount,
        databaseDurationMs: database.databaseDurationMs,
        slowQueryCategories: database.slowQueryCategories,
      }, 'RequestPerformance');
    });

    runWithRequestPerformanceContext(context, next);
  }
}
