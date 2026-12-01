import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module';
import { StructuredLogger } from './common/logging/structured-logger.service';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { rawBody: true });
  const logger = app.get(StructuredLogger);
  app.useLogger(logger);
  app.enableShutdownHooks();

  // The deployed service is expected behind one managed ingress/proxy hop.
  // This must be changed if the production topology adds or removes a hop.
  const httpServer = app.getHttpAdapter().getInstance();
  httpServer.set('trust proxy', 1);

  const config = app.get(ConfigService);
  const appUrl = config.get<string>('appUrl');
  const nodeEnv = config.get<string>('nodeEnv');
  const allowedOrigins = [
    appUrl,
    'https://app.liorandb.com',
    'https://studio.liorandb.com',
    ...(nodeEnv === 'development' ? ['http://localhost:3000'] : []),
  ].filter(Boolean);
  app.enableCors({
    credentials: true,
    allowedHeaders: ['Accept', 'Content-Type', 'X-CSRF-Token', 'Idempotency-Key', 'Cache-Control', 'Pragma'],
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

  await app.listen(config.get<number>('port', 3000), '0.0.0.0');
}
void bootstrap();
