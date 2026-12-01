import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module';

export async function createIsolatedApp(): Promise<INestApplication> {
  if (process.env.NODE_ENV !== 'test' || process.env.LIORANDB_MEMORY_STORE !== 'true') {
    throw new Error('Refusing to create an app outside the isolated test environment.');
  }
  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = module.createNestApplication();
  await app.init();
  return app;
}
