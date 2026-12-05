import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module';
import { StructuredLogger } from './common/logging/structured-logger.service';
import * as express from 'express';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { rawBody: true, bodyParser: false });
  const logger = app.get(StructuredLogger);
  app.useLogger(logger);
  app.enableShutdownHooks();

  const config = app.get(ConfigService);

  // The deployed service is expected behind one managed ingress/proxy hop.
  // This must be changed if the production topology adds or removes a hop.
  const httpServer = app.getHttpAdapter().getInstance();
  httpServer.disable('x-powered-by');
  httpServer.set('trust proxy', config.get<number>('trustProxyHops', 1));
  // Bound parser memory and give stalled requests a deterministic outcome.
  httpServer.use(express.json({ limit: '64kb', verify: (req: any, _res, buffer) => { req.rawBody = Buffer.from(buffer); } }));
  httpServer.use(express.urlencoded({ extended: false, limit: '16kb' }));
  httpServer.use((req: any, res: any, next: () => void) => {
    const timeoutMs = 15_000;
    const timer = setTimeout(() => {
      if (res.headersSent) return res.destroy();
      res.status(408).json({ error: 'Request timed out', code: 'REQUEST_TIMEOUT' });
    }, timeoutMs);
    res.once('finish', () => clearTimeout(timer));
    res.once('close', () => clearTimeout(timer));
    next();
  });

  const appUrl = config.get<string>('appUrl');
  const nodeEnv = config.get<string>('nodeEnv');
  const isProduction = process.env.NODE_ENV === 'production' || nodeEnv === 'production';
  const allowedOrigins = [
    appUrl,
    'https://app.liorandb.com',
    'https://studio.liorandb.com',
    ...(!isProduction ? ['http://localhost:3000', 'http://127.0.0.1:3000'] : []),
    ...(!isProduction && (process.env.NODE_ENV === 'test' || nodeEnv === 'test') ? ['http://127.0.0.1:5050'] : []),
  ].filter(Boolean);
  app.enableCors({
    credentials: true,
    allowedHeaders: ['Accept', 'Content-Type', 'X-CSRF-Token', 'Idempotency-Key', 'Cache-Control', 'Pragma'],
    exposedHeaders: ['X-CSRF-Token', 'X-Request-Id'],
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
      return callback(new Error('Origin not allowed'), false);
    },
  });

  // Express body-parser errors occur before Nest exception filters. Convert
  // oversized JSON payloads into a stable 413 instead of an opaque 500.
  httpServer.use((error: any, _req: unknown, res: any, next: (error?: unknown) => void) => {
    if (error?.type === 'entity.too.large' || error?.status === 413) {
      return res.status(413).json({ error: 'Request body too large', code: 'PAYLOAD_TOO_LARGE' });
    }
    return next(error);
  });

  await app.listen(config.get<number>('port', 5000), '0.0.0.0');
}
void bootstrap();
