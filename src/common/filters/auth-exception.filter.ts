import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { AccountVerificationRequiredError, AppError } from '../errors';

@Catch()
export class AuthExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    if (response.headersSent) return;
    if (error instanceof AccountVerificationRequiredError) {
      response.status(error.statusCode).json({ error: error.code, message: error.message, redirectTo: error.redirectTo });
      return;
    }
    if (error instanceof AppError) {
      response.status(error.statusCode).json({ error: error.message, code: error.code });
      return;
    }
    const status = typeof (error as { getStatus?: () => number })?.getStatus === 'function'
      ? (error as { getStatus: () => number }).getStatus()
      : 500;
    const body = (error as { getResponse?: () => unknown })?.getResponse?.();
    if (body && typeof body === 'object') {
      response.status(status).json(body);
      return;
    }
    response.status(status).json({ error: status === 500 ? 'An unexpected error occurred' : String(body || error) });
  }
}

