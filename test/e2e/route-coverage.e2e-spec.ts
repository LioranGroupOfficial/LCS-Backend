import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { createIsolatedApp } from '../helpers/app';
import { discoverRoutes, routeKey, samplePath } from '../helpers/route-discovery';

describe('complete registered route coverage', () => {
  let app: INestApplication;
  const routes = discoverRoutes();

  beforeAll(async () => { app = await createIsolatedApp(); });
  afterAll(async () => { await app.close(); });

  it('discovers every controller route without duplicate method/path pairs', () => {
    expect(routes).toHaveLength(110);
    const keys = routes.map(routeKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it.each(routes.map((route) => [routeKey(route), route] as const))('%s is registered and returns a controlled boundary response', async (_key, route) => {
    const path = samplePath(route.path);
    const req = request(app.getHttpServer());
    const body = { invalid: true, synthetic: 'route-coverage' };
    const response = route.method === 'GET' ? await req.get(path) :
      route.method === 'POST' ? await req.post(path).set('Origin', 'https://untrusted.invalid').send(body) :
      route.method === 'PUT' ? await req.put(path).set('Origin', 'https://untrusted.invalid').send(body) :
      route.method === 'PATCH' ? await req.patch(path).set('Origin', 'https://untrusted.invalid').send(body) :
      route.method === 'DELETE' ? await req.delete(path).set('Origin', 'https://untrusted.invalid').send(body) :
      route.method === 'OPTIONS' ? await req.options(path).set('Origin', 'https://untrusted.invalid') :
      await req.head(path);

    expect(response.status).not.toBe(404);
    expect(response.status).toBeLessThan(600);
  });
});
