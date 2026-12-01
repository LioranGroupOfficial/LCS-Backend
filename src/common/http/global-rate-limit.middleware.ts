import { Injectable, NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { RateLimitService } from '../guards/rate-limit.service';

@Injectable()
export class GlobalRateLimitMiddleware implements NestMiddleware {
  constructor(private readonly rateLimit: RateLimitService) {}

  use(req: Request, res: Response, next: NextFunction): void {
    if (req.path === '/health/live' || req.path === '/health/ready') {
      next();
      return;
    }

    const result = this.rateLimit.check('global', req.ip || 'unknown');
    if (!result.allowed) {
      res.setHeader('Retry-After', Math.max(1, Math.ceil((result.resetAt.getTime() - Date.now()) / 1000)));
      res.status(429).json({ error: 'Too many requests. Please try again later.', code: 'RATE_LIMITED' });
      return;
    }
    next();
  }
}
