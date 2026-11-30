import { Injectable, LoggerService } from '@nestjs/common';

const SENSITIVE_KEY = /(pass(word)?|secret|token|authorization|cookie|credential|api[-_]?key|private[-_]?key)/i;

function redact(value: unknown, key = ''): unknown {
  if (SENSITIVE_KEY.test(key)) return '[REDACTED]';
  if (typeof value === 'string') {
    return value
      .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
      .replace(/(mongodb(?:\+srv)?|liorandb(?:\+https)?)\:\/\/[^\s]+/gi, '$1://[REDACTED]');
  }
  if (Array.isArray(value)) return value.map((item) => redact(item));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v, k)]));
  }
  return value;
}

@Injectable()
export class StructuredLogger implements LoggerService {
  private write(level: string, message: unknown, context?: string, extra?: unknown): void {
    const record = redact({
      timestamp: new Date().toISOString(),
      level,
      context,
      message,
      ...(extra && typeof extra === 'object' ? extra : {}),
    });
    process.stdout.write(`${JSON.stringify(record)}\n`);
  }

  log(message: unknown, context?: string) { this.write('info', message, context); }
  error(message: unknown, trace?: string, context?: string) { this.write('error', message, context, { trace }); }
  warn(message: unknown, context?: string) { this.write('warn', message, context); }
  debug(message: unknown, context?: string) { this.write('debug', message, context); }
  verbose(message: unknown, context?: string) { this.write('verbose', message, context); }
  fatal(message: unknown, context?: string) { this.write('fatal', message, context); }
}

