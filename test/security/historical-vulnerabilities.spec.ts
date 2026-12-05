import fs from 'node:fs';
import path from 'node:path';
import { RateLimitService } from '../../src/common/guards/rate-limit.service';
import {
  ACCOUNT_VERIFICATION_AMOUNT_PAISE,
  ACCOUNT_VERIFICATION_CURRENCY,
  isAuthoritativeAccountVerificationRecord,
  isCapturedAccountVerificationPayment,
} from '../../src/modules/payments/payment-policy';

const root = process.cwd();
const read = (relative: string) => fs.readFileSync(path.resolve(root, relative), 'utf8');

describe('historical vulnerability regression suite', () => {
  describe('account-verification payment authority', () => {
    it.each([
      ['exact captured INR payment', { id: 'pay_1', order_id: 'order_1', amount: 3000, currency: 'INR', status: 'captured' }, true],
      ['captured flag omitted', { id: 'pay_1', order_id: 'order_1', amount: 3000, currency: 'INR', status: 'captured' }, true],
      ['captured flag true', { id: 'pay_1', order_id: 'order_1', amount: 3000, currency: 'INR', status: 'captured', captured: true }, true],
      ['one rupee payment', { id: 'pay_1', order_id: 'order_1', amount: 100, currency: 'INR', status: 'captured' }, false],
      ['2999 paise payment', { id: 'pay_1', order_id: 'order_1', amount: 2999, currency: 'INR', status: 'captured' }, false],
      ['3001 paise payment', { id: 'pay_1', order_id: 'order_1', amount: 3001, currency: 'INR', status: 'captured' }, false],
      ['wrong currency', { id: 'pay_1', order_id: 'order_1', amount: 3000, currency: 'USD', status: 'captured' }, false],
      ['authorized but not captured', { id: 'pay_1', order_id: 'order_1', amount: 3000, currency: 'INR', status: 'authorized' }, false],
      ['failed payment', { id: 'pay_1', order_id: 'order_1', amount: 3000, currency: 'INR', status: 'failed' }, false],
      ['wrong order', { id: 'pay_1', order_id: 'order_2', amount: 3000, currency: 'INR', status: 'captured' }, false],
      ['missing payment id', { order_id: 'order_1', amount: 3000, currency: 'INR', status: 'captured' }, false],
      ['fractional amount', { id: 'pay_1', order_id: 'order_1', amount: 3000.5, currency: 'INR', status: 'captured' }, false],
      ['captured false', { id: 'pay_1', order_id: 'order_1', amount: 3000, currency: 'INR', status: 'captured', captured: false }, false],
      ['empty object', {}, false],
      ['null payment', null, false],
    ])('%s is accepted only under the exact capture policy', (_name, payment, expected) => {
      expect(isCapturedAccountVerificationPayment(payment, 'order_1')).toBe(expected);
    });

    it.each([
      ['valid pending record', { type: 'account_verification', amountPaise: 3000, currency: 'INR' }, true],
      ['valid paid record', { type: 'account_verification', amountPaise: 3000, currency: 'INR', status: 'PAID' }, true],
      ['one rupee record', { type: 'account_verification', amountPaise: 100, currency: 'INR' }, false],
      ['rupee field cannot replace paise', { type: 'account_verification', amount: 30, currency: 'INR' }, false],
      ['wrong type', { type: 'invoice', amountPaise: 3000, currency: 'INR' }, false],
      ['wrong currency', { type: 'account_verification', amountPaise: 3000, currency: 'USD' }, false],
      ['string amount', { type: 'account_verification', amountPaise: '3000', currency: 'INR' }, false],
      ['missing record', null, false],
    ])('%s is an authoritative server record only when exact', (_name, record, expected) => {
      expect(isAuthoritativeAccountVerificationRecord(record as any)).toBe(expected);
    });

    it('keeps the policy at INR 3000 paise', () => {
      expect(ACCOUNT_VERIFICATION_AMOUNT_PAISE).toBe(3000);
      expect(ACCOUNT_VERIFICATION_CURRENCY).toBe('INR');
    });
  });

  describe('availability and bounded local controls', () => {
    it.each(['client-a', 'client-b', 'client-c', 'client-d', 'client-e'])('limits repeated login traffic for %s', (client) => {
      const limiter = new RateLimitService();
      const results = Array.from({ length: 15 }, () => limiter.check('login', client));
      expect(results.filter((item) => item.allowed)).toHaveLength(10);
      expect(results.slice(10).every((item) => !item.allowed)).toBe(true);
    });

    it('rejects new limiter identities instead of growing without bound', () => {
      const limiter = new RateLimitService();
      for (let i = 0; i < 10_001; i++) limiter.check('login', `synthetic-${i}`);
      expect((limiter as any).store.size).toBeLessThanOrEqual(10_000);
      expect(limiter.check('login', 'overflow-identity').allowed).toBe(false);
    });

    it('coalesces concurrent database connection attempts', () => {
      const source = read('src/database/connection.ts');
      expect(source).toContain('global.__liorandbPromise');
      expect(source).not.toContain("collection('__liorandb_auth_probe__')");
      expect(source).toContain("collection('users').findOne");
      expect(source).toContain('global.__liorandbPermanentFailure');
      expect(source).toContain('requestTimeoutMS: 15000');
      expect(source).toContain('connectTimeoutMS: 10000');
    });

    it('bounds HTTP JSON and urlencoded bodies', () => {
      const source = read('src/main.ts');
      expect(source).toMatch(/express\.json\(\{\s*limit:\s*'64kb'/);
      expect(source).toContain("express.urlencoded({ extended: false, limit: '16kb' }");
    });

    it('has a deterministic request timeout response', () => {
      const source = read('src/main.ts');
      expect(source).toContain('timeoutMs = 15_000');
      expect(source).toContain("code: 'REQUEST_TIMEOUT'");
    });
  });

  describe('authorization and privilege lifecycle', () => {
    it.each([
      'admin-billing.controller.ts',
      'admin-databases.controller.ts',
      'admin-hosting.controller.ts',
      'admin-instances.controller.ts',
      'admin-shared-hosting.controller.ts',
      'coupons/coupons.controller.ts',
      'support/support.controller.ts',
      'wallet/wallet.controller.ts',
    ])('%s declares session and role guards for administrative routes', (file) => {
      const relative = file.includes('/') ? `src/modules/${file}` : `src/modules/admin/${file}`;
      const source = read(relative);
      expect(source).toMatch(/@UseGuards\([^)]*SessionAuthGuard/);
      expect(source).toContain('@Roles(');
      expect(source).toContain('RolesGuard');
    });

    it('protects database reconnect with admin authorization', () => {
      const source = read('src/modules/control-plane/system-database.controller.ts');
      expect(source).toMatch(/@UseGuards\([^)]*SessionAuthGuard/);
      expect(source).toContain("@Roles('admin')");
    });

    it.each([
      ['session validation failure', 'if (!session?.userId)'],
      ['inactive user', 'user.isActive === false'],
      ['session version mismatch', 'session.sessionVersion ?? 0'],
      ['role change mismatch', 'session.role !== user.role'],
      ['database-backed role', 'role: user.role'],
    ])('fails closed on %s', (_name, sourceFragment) => {
      expect(read('src/common/guards/auth.guards.ts')).toContain(sourceFragment);
    });

    it.each([
      ['password reset', 'sessionVersion: 1'],
      ['customer password change', 'sessionVersion: 1'],
    ])('invalidates sessions after %s', (_name, _expected) => {
      const source = read(_name === 'password reset' ? 'src/modules/auth/auth.service.ts' : 'src/modules/customers/customer-account.controller.ts');
      expect(source).toContain('$inc: { sessionVersion: 1 }');
    });

    it('does not treat session role as authoritative', () => {
      const source = read('src/common/guards/auth.guards.ts');
      expect(source).toContain('const user = await User.findById(session.userId).lean()');
      expect(source).toContain('role: user.role');
    });
  });

  describe('payment source invariants', () => {
    it.each([
      ['client amount is ignored', 'amount: ACCOUNT_VERIFICATION_AMOUNT_RUPEES'],
      ['account verification amount is fixed', 'ACCOUNT_VERIFICATION_AMOUNT_PAISE'],
      ['provider order response is checked', 'order.amount !== ACCOUNT_VERIFICATION_AMOUNT_PAISE'],
      ['payment owner is checked', 'authoritative?.userId.toString() !== sessionUser.userId'],
      ['payment record is not upserted', 'Payment.findOne({ razorpayOrderId: orderId })'],
      ['captured status is required', 'isCapturedAccountVerificationPayment(payment, orderId)'],
      ['webhook requires stored payment', 'if (!payment)'],
      ['webhook uses settlement service', 'this.settlement.settle'],
      ['webhook errors do not leak internals', "Webhook processing failed"],
    ])('enforces %s', (_name, fragment) => {
      const controller = read('src/modules/account-verification/account-verification.controller.ts');
      const webhook = read('src/modules/webhooks/razorpay-webhook.controller.ts');
      expect(`${controller}\n${webhook}`).toContain(fragment);
    });

    it('does not trust webhook notes as an account owner', () => {
      expect(read('src/modules/webhooks/razorpay-webhook.controller.ts')).not.toContain('notes?.userId');
    });

    it('does not reintroduce payment upsert settlement', () => {
      expect(read('src/modules/payments/account-verification-payment.service.ts')).not.toContain('upsert: true');
    });
  });
});
