import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { createIsolatedApp } from '../helpers/app';

describe('HTTP security boundaries', () => {
  let app: INestApplication;
  beforeAll(async () => { app = await createIsolatedApp(); });
  afterAll(async () => { await app.close(); });

  it('serves liveness without dependency diagnostics', async () => {
    const response = await request(app.getHttpServer()).get('/health/live').expect(200);
    expect(response.body).toEqual({ status: 'ok' });
    expect(JSON.stringify(response.body)).not.toMatch(/secret|password|token|credential/i);
  });

  it('returns a controlled unavailable readiness response with no internals', async () => {
    const response = await request(app.getHttpServer()).get('/health/ready');
    expect([200, 503]).toContain(response.status);
    expect(JSON.stringify(response.body)).not.toMatch(/127\.0\.0\.1|27018|password|token/i);
  });

  it('sets security headers and correlation id', async () => {
    const response = await request(app.getHttpServer()).get('/');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBe('DENY');
    expect(response.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(response.headers['x-request-id']).toBeTruthy();
  });

  it('rejects untrusted origins on state-changing browser requests', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/auth/signup')
      .set('Origin', 'https://untrusted.invalid')
      .send({ email: 'safe@example.invalid', password: 'StrongPass1!', confirmPassword: 'StrongPass1!' });
    expect(response.status).toBe(403);
    expect(response.body).not.toHaveProperty('stack');
  });

  it('allows server-to-server Studio redemption to reach token validation without a browser Origin', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/studio/handoff')
      .set('Accept', 'application/json')
      .send({ token: 'invalid' });
    expect(response.status).toBe(401);
    expect(response.body).toHaveProperty('code', 'HANDOFF_INVALID');
  });

  it('accepts a trusted local origin for a validation-only signup request', async () => {
    const agent = request.agent(app.getHttpServer());
    const bootstrap = await agent.get('/api/auth/me').set('Origin', 'http://127.0.0.1:5050');
    const response = await agent
      .post('/api/auth/signup')
      .set('Origin', 'http://127.0.0.1:5050')
      .set('X-CSRF-Token', bootstrap.body.csrfToken)
      .send({ email: 'not-an-email', password: 'weak', confirmPassword: 'weak' });
    expect(response.status).toBe(400);
    expect(response.body).toHaveProperty('error', 'Validation failed');
  });

  it.each([
    ['/api/customer/dashboard/summary', 'GET'],
    ['/api/customer/notifications', 'GET'],
    ['/api/instances', 'GET'],
    ['/api/invoices', 'GET'],
    ['/api/admin/billing/invoices', 'GET'],
    ['/api/admin/hosting', 'GET'],
    ['/api/admin/databases', 'GET'],
    ['/api/admin/shared-hosting', 'GET'],
    ['/api/system/database/reconnect', 'POST'],
    ['/api/support-not-real', 'GET'],
  ])('does not expose protected route %s to unauthenticated callers', async (path, method) => {
    const response = method === 'GET' ? await request(app.getHttpServer()).get(path) : await request(app.getHttpServer()).post(path);
    if (path === '/api/support-not-real') expect(response.status).toBe(404);
    else expect([401, 403]).toContain(response.status);
  });

  it('does not expose webhook or cron internals without authentication material', async () => {
    const webhook = await request(app.getHttpServer()).post('/api/webhooks/razorpay').send({ event: 'payment.captured' });
    const cron = await request(app.getHttpServer()).post('/api/cron/renewals').send({});
    expect(webhook.status).toBe(400);
    expect(cron.status).toBe(401);
    expect(JSON.stringify(webhook.body)).not.toMatch(/secret|password|stack/i);
    expect(JSON.stringify(cron.body)).not.toMatch(/secret|password|stack/i);
  });

  it('preserves raw webhook body verification semantics', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', 'invalid')
      .send('{"event":"payment.captured"}');
    expect(response.status).toBe(400);
  });

  it('handles a bounded oversized synthetic JSON fixture without a 5xx', async () => {
    const agent = request.agent(app.getHttpServer());
    const bootstrap = await agent.get('/api/auth/me').set('Origin', 'http://127.0.0.1:5050');
    const response = await agent
      .post('/api/auth/signup')
      .set('Origin', 'http://127.0.0.1:5050')
      .set('X-CSRF-Token', bootstrap.body.csrfToken)
      .send({ padding: 'x'.repeat(64 * 1024) });
    expect(response.status).toBe(400);
  });
});
