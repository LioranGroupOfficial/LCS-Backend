import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from '../../src/common/guards/auth.guards';
import { RateLimitService } from '../../src/common/guards/rate-limit.service';
import { isCapturedPayment } from '../../src/modules/payments/payment-policy';

describe('production hardening regressions', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('requires captured INR payments to match the authoritative order and amount', () => {
    expect(isCapturedPayment({ id: 'pay_1', order_id: 'order_1', amount: 3000, currency: 'INR', status: 'captured' }, 'order_1', 3000, 'INR')).toBe(true);
    expect(isCapturedPayment({ id: 'pay_1', order_id: 'order_1', amount: 3000, currency: 'INR', status: 'authorized' }, 'order_1', 3000, 'INR')).toBe(false);
    expect(isCapturedPayment({ id: 'pay_1', order_id: 'order_1', amount: 3001, currency: 'INR', status: 'captured' }, 'order_1', 3000, 'INR')).toBe(false);
    expect(isCapturedPayment({ id: 'pay_1', order_id: 'order_2', amount: 3000, currency: 'INR', status: 'captured' }, 'order_1', 3000, 'INR')).toBe(false);
  });

  it('fails closed for administrative routes without role metadata', () => {
    const reflector = { getAllAndOverride: jest.fn().mockReturnValue(undefined) } as unknown as Reflector;
    const guard = new RolesGuard(reflector);
    const context = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({ getRequest: () => ({ path: '/api/admin/forgotten-guard' }) }),
    } as unknown as ExecutionContext;
    expect(() => guard.canActivate(context)).toThrow(ForbiddenException);
  });

  it('keeps the local rate limiter bounded and cleans expired state', () => {
    const service = new RateLimitService();
    const store = (service as unknown as { store: Map<string, unknown> }).store;
    store.set('expired', { count: 1, resetAt: new Date(Date.now() - 1) });
    (service as unknown as { cleanupExpired: () => void }).cleanupExpired();
    expect(store.has('expired')).toBe(false);
    service.onModuleDestroy();
  });
});
