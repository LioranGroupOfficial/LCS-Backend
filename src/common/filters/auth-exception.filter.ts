import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import type { Request } from 'express';
import { AccountVerificationRequiredError, AppError } from '../errors';
import { StructuredLogger } from '../logging/structured-logger.service';
import { getRequestPerformanceSnapshot } from '../../database/performance';
import { isDatabaseAuthenticationError, isDatabaseStoragePressureError } from '../../database/connection';
import { LioranDBAdminError } from '../../integrations/liorandb-admin/errors';

const MAX_DIAGNOSTIC_TEXT_LENGTH = 2_000;

function sanitizeDiagnosticText(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  return value
    .replace(/Bearer\s+[^\s]+/gi, 'Bearer [REDACTED]')
    .replace(/(?:mongodb(?:\+srv)?|liorandb(?:\+https)?)\:\/\/[^\s]+/gi, '[REDACTED_URI]')
    .replace(
      /(pass(?:word)?|secret|token|authorization|cookie|credential|api[-_]?key|private[-_]?key)\s*[:=]\s*([^\s,;]+)/gi,
      '$1=[REDACTED]'
    )
    .slice(0, MAX_DIAGNOSTIC_TEXT_LENGTH);
}

function errorType(error: unknown): string {
  if (error instanceof Error && error.name) return error.name;
  return typeof error;
}

function errorDetails(error: unknown): Record<string, unknown> {
  const value = error && typeof error === 'object' ? (error as Record<string, unknown>) : {};
  const cause = value.cause;
  const causeValue = cause && typeof cause === 'object' ? (cause as Record<string, unknown>) : {};
  const errorMessage = error instanceof Error ? error.message : String(error);
  const causeMessage = cause instanceof Error ? cause.message : undefined;
  return {
    exceptionType: errorType(error),
    errorCode: typeof value.code === 'string' ? value.code : typeof causeValue.code === 'string' ? causeValue.code : undefined,
    failedOperation:
      typeof value.operation === 'string'
        ? value.operation
        : typeof causeValue.operation === 'string'
          ? causeValue.operation
          : undefined,
    sanitizedMessage: sanitizeDiagnosticText(errorMessage),
    sanitizedStackTrace: sanitizeDiagnosticText(error instanceof Error ? error.stack : undefined),
    underlyingCause: cause
      ? {
          exceptionType: errorType(cause),
          errorCode: typeof causeValue.code === 'string' ? causeValue.code : undefined,
          sanitizedMessage: sanitizeDiagnosticText(causeMessage || String(cause)),
        }
      : undefined,
  };
}

function databaseDependencyFailure(error: unknown): { status: number; code: string; message: string } | undefined {
  if (isDatabaseAuthenticationError(error)) {
    return { status: 503, code: 'DATABASE_AUTHENTICATION_UNAVAILABLE', message: 'Database service is currently unavailable. Please try again.' };
  }
  if (isDatabaseStoragePressureError(error)) {
    return { status: 503, code: 'DATABASE_STORAGE_PRESSURE', message: 'Database service is temporarily under storage pressure. Please try again later.' };
  }

  let current: unknown = error;
  for (let depth = 0; depth < 8 && current; depth += 1) {
    const value = current && typeof current === 'object' ? (current as Record<string, unknown>) : {};
    const category = typeof value.category === 'string' ? value.category : '';
    const code = typeof value.code === 'string' ? value.code : '';
    if (['network', 'server-unavailable', 'timeout'].includes(category) || /^(LDB_(CONNECTION|SERVER|REQUEST_TIMEOUT)|CONNECTION_|SERVER_)/u.test(code)) {
      return {
        status: category === 'timeout' || code === 'LDB_REQUEST_TIMEOUT' ? 504 : 503,
        code: category === 'timeout' || code === 'LDB_REQUEST_TIMEOUT' ? 'DATABASE_TIMEOUT' : 'DATABASE_UNAVAILABLE',
        message: 'Database service is currently unavailable. Please try again.',
      };
    }
    current = value.cause;
  }
  return undefined;
}

@Catch()
export class AuthExceptionFilter implements ExceptionFilter {
  constructor(private readonly logger: StructuredLogger) {}

  catch(error: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const request = host.switchToHttp().getRequest<Request>();
    const requestId = request?.correlationId;
    const dependencyFailure = databaseDependencyFailure(error);
    const status = typeof (error as { getStatus?: () => number })?.getStatus === 'function'
      ? (error as { getStatus: () => number }).getStatus()
      : error instanceof AppError
        ? error.statusCode
        : error instanceof LioranDBAdminError
          ? error.statusCode
            : dependencyFailure?.status ?? 500;
    const performance = getRequestPerformanceSnapshot();

    if (status >= 500) {
      this.logger.error(
        {
          event: 'unexpected_http_exception',
          requestId,
          method: request?.method,
          route: request?.route?.path || request?.path,
          httpStatus: status,
          requestDurationMs: Math.max(0, Date.now() - Number(response?.locals?.requestStartedAt || Date.now())),
          databaseOperation: performance.databaseOperation,
          databaseOperationCount: performance.databaseOperationCount,
          databaseDurationMs: performance.databaseDurationMs,
          slowQueryCategories: performance.slowQueryCategories,
          ...errorDetails(error),
        },
        undefined,
        'AuthExceptionFilter'
      );
    }

    if (response.headersSent) return;
    if (error instanceof AccountVerificationRequiredError) {
      response.status(error.statusCode).json({ error: error.code, message: error.message, redirectTo: error.redirectTo, ...(requestId ? { requestId } : {}) });
      return;
    }
    if (error instanceof AppError) {
      response.status(error.statusCode).json({ error: error.message, code: error.code, ...(requestId ? { requestId } : {}) });
      return;
    }
    if (error instanceof LioranDBAdminError) {
      response.status(error.statusCode).json({ error: error.safeMessage, code: error.code, ...(requestId ? { requestId } : {}) });
      return;
    }
    if (dependencyFailure) {
      response.status(dependencyFailure.status).json({ error: dependencyFailure.message, code: dependencyFailure.code, ...(requestId ? { requestId } : {}) });
      return;
    }
    const body = (error as { getResponse?: () => unknown })?.getResponse?.();
    if (body && typeof body === 'object' && status < 500) {
      response.status(status).json({ ...(body as Record<string, unknown>), ...(requestId ? { requestId } : {}) });
      return;
    }
    response.status(status).json({ error: status >= 500 ? 'An unexpected error occurred' : 'Request failed', ...(requestId ? { requestId } : {}) });
  }
}

