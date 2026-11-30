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
  const allowedOrigins = [appUrl, 'https://app.liorandb.com', 'https://studio.liorandb.com'].filter(Boolean);
  app.enableCors({
    credentials: true,
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
      return callback(new Error('Origin not allowed'), false);
    },
  });

  await app.listen(config.get<number>('port', 3000), '0.0.0.0');
}
void bootstrap();
