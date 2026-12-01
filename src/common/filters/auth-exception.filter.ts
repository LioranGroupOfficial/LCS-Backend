import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import type { Request } from 'express';
import { AccountVerificationRequiredError, AppError } from '../errors';

@Catch()
export class AuthExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const request = host.switchToHttp().getRequest<Request>();
    const requestId = request?.correlationId;
    if (response.headersSent) return;
    if (error instanceof AccountVerificationRequiredError) {
      response.status(error.statusCode).json({ error: error.code, message: error.message, redirectTo: error.redirectTo, ...(requestId ? { requestId } : {}) });
      return;
    }
    if (error instanceof AppError) {
      response.status(error.statusCode).json({ error: error.message, code: error.code, ...(requestId ? { requestId } : {}) });
      return;
    }
    const status = typeof (error as { getStatus?: () => number })?.getStatus === 'function'
      ? (error as { getStatus: () => number }).getStatus()
      : 500;
    const body = (error as { getResponse?: () => unknown })?.getResponse?.();
    if (body && typeof body === 'object' && status < 500) {
      response.status(status).json({ ...(body as Record<string, unknown>), ...(requestId ? { requestId } : {}) });
      return;
    }
    response.status(status).json({ error: status >= 500 ? 'An unexpected error occurred' : 'Request failed', ...(requestId ? { requestId } : {}) });
  }
}

