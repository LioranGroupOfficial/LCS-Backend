import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { Observable } from 'rxjs';
import { AppError } from '../errors';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const SAFE_TOKEN = /^[A-Fa-f0-9]{64}$/;

@Injectable()
export class CsrfInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<Request>();
    if (MUTATING_METHODS.has(req.method) && this.hasSessionCookie(req) && !this.isValidRequest(req)) {
      throw new AppError('CSRF validation failed.', 403, 'CSRF_INVALID');
    }
    return next.handle();
  }

  private hasSessionCookie(req: Request): boolean {
    return /(?:^|;\s*)liorandb_session=/.test(req.headers.cookie || '');
  }

  private isValidRequest(req: Request): boolean {
    const allowedOrigins = new Set([process.env.APP_URL, 'https://app.liorandb.com', 'https://studio.liorandb.com'].filter(Boolean));
    const origin = req.get('origin');
    if (origin && allowedOrigins.has(origin)) return true;
    const referer = req.get('referer');
    if (referer) {
      try {
        if (allowedOrigins.has(new URL(referer).origin)) return true;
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

