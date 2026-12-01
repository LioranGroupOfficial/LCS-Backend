import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { Observable } from 'rxjs';
import { AppError } from '../errors';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const SAFE_TOKEN = /^[A-Fa-f0-9]{64}$/;

function allowedOrigins(): Set<string> {
  return new Set([
    process.env.APP_URL,
    'https://app.liorandb.com',
    'https://studio.liorandb.com',
    ...(process.env.NODE_ENV === 'development' ? ['http://localhost:3000'] : []),
  ].filter((origin): origin is string => Boolean(origin)));
}

@Injectable()
export class CsrfInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<Request>();
    const browserStateChangingRequest = this.hasSessionCookie(req) || Boolean(req.get('origin') || req.get('referer'));
    if (MUTATING_METHODS.has(req.method) && browserStateChangingRequest && !this.isValidRequest(req)) {
      throw new AppError('CSRF validation failed.', 403, 'CSRF_INVALID');
    }
    return next.handle();
  }

  private hasSessionCookie(req: Request): boolean {
    return /(?:^|;\s*)liorandb_session=/.test(req.headers.cookie || '');
  }

  private isValidRequest(req: Request): boolean {
    const origins = allowedOrigins();
    const origin = req.get('origin');
    if (origin && origins.has(origin)) return true;
    const referer = req.get('referer');
    if (referer) {
      try {
        if (origins.has(new URL(referer).origin)) return true;
      } catch {
        return false;
      }
    }
    const csrfCookie = this.readCookie(req.headers.cookie || '', 'liorandb_csrf');
    const csrfHeader = req.get('x-csrf-token');
    return !!csrfCookie && csrfCookie === csrfHeader && SAFE_TOKEN.test(csrfHeader || '');
  }

  private readCookie(cookieHeader: string, name: string): string | undefined {
    const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
    return match ? decodeURIComponent(match[1]) : undefined;
  }
}

