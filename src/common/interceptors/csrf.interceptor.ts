import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { Observable } from 'rxjs';
import { AppError } from '../errors';
import { StructuredLogger } from '../logging/structured-logger.service';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const SAFE_TOKEN = /^[A-Fa-f0-9]{64}$/;

function allowedOrigins(): Set<string> {
  return new Set([
    process.env.APP_URL,
    'https://app.liorandb.com',
    'https://studio.liorandb.com',
    ...(process.env.NODE_ENV === 'development' ? ['http://localhost:3000'] : []),
    ...(process.env.NODE_ENV === 'test' ? ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://127.0.0.1:5050'] : []),
  ].filter((origin): origin is string => Boolean(origin)));
}

@Injectable()
export class CsrfInterceptor implements NestInterceptor {
  constructor(private readonly logger: StructuredLogger) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<Request>();
    const browserStateChangingRequest = this.hasSessionCookie(req) || Boolean(req.get('origin') || req.get('referer'));
    if (MUTATING_METHODS.has(req.method) && browserStateChangingRequest && !this.isValidRequest(req)) {
      this.logger.warn(
        {
          event: 'csrf_validation_failed',
          requestId: req.correlationId,
          method: req.method,
          route: req.route?.path || req.path,
          originPresent: Boolean(req.get('origin')),
          refererPresent: Boolean(req.get('referer')),
          originAllowed: this.isAllowedOrigin(req),
          csrfCookieSet: Boolean(this.readCookie(req.headers.cookie || '', 'liorandb_csrf')),
          csrfHeaderSet: Boolean(req.get('x-csrf-token')),
          csrfMatched: this.hasMatchingToken(req),
        },
        'CsrfInterceptor'
      );
      throw new AppError('CSRF validation failed.', 403, 'CSRF_INVALID');
    }
    return next.handle();
  }

  private hasSessionCookie(req: Request): boolean {
    return /(?:^|;\s*)liorandb_session=/.test(req.headers.cookie || '');
  }

  private isValidRequest(req: Request): boolean {
    return this.isAllowedOrigin(req) && this.hasMatchingToken(req);
  }

  private isAllowedOrigin(req: Request): boolean {
    const origins = allowedOrigins();
    const origin = req.get('origin');
    if (origin) return origins.has(origin);
    const referer = req.get('referer');
    if (referer) {
      try {
        if (origins.has(new URL(referer).origin)) return true;
      } catch {
        return false;
      }
    }
    return true;
  }

  private hasMatchingToken(req: Request): boolean {
    const csrfCookie = this.readCookie(req.headers.cookie || '', 'liorandb_csrf');
    const csrfHeader = req.get('x-csrf-token');
    return !!csrfCookie && csrfCookie === csrfHeader && SAFE_TOKEN.test(csrfHeader || '');
  }

  private readCookie(cookieHeader: string, name: string): string | undefined {
    const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
    if (!match) return undefined;
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return undefined;
    }
  }
}

