import { clearMemoryStore } from '../../src/database/adapter';
import { Payment, User } from '../../src/database';
import { AccountVerificationPaymentService } from '../../src/modules/payments/account-verification-payment.service';

describe('account-verification settlement behavior', () => {
  const service = new AccountVerificationPaymentService();

  beforeEach(() => clearMemoryStore());

  async function fixture(overrides: Record<string, unknown> = {}) {
    const user = await User.create({ email: `fixture-${Date.now()}-${Math.random()}@example.invalid`, passwordHash: 'synthetic', emailVerified: true });
    const payment = await Payment.create({
      userId: user._id,
      amount: 30,
      amountPaise: 3000,
      currency: 'INR',
      status: 'PENDING',
      type: 'account_verification',
      razorpayOrderId: 'order_fixture',
      ...overrides,
    });
    return { user, payment };
  }

  it('settles an exact pending server-created payment', async () => {
    const { user } = await fixture();
    const result = await service.settle({ orderId: 'order_fixture', paymentId: 'pay_fixture', userId: user._id.toString() });
    expect(result).toEqual({ settled: true, alreadySettled: false });
    expect((await User.findById(user._id).lean())?.accountVerification?.feePaid).toBe(true);
    expect((await Payment.findOne({ razorpayOrderId: 'order_fixture' }).lean())?.status).toBe('PAID');
  });

  it.each([
    ['unknown order', {}, 'AUTHORITATIVE_PAYMENT_NOT_FOUND'],
    ['one rupee record', { amountPaise: 100 }, 'AUTHORITATIVE_PAYMENT_NOT_FOUND'],
    ['wrong currency', { currency: 'USD' }, 'AUTHORITATIVE_PAYMENT_NOT_FOUND'],
    ['wrong type', { type: 'invoice' }, 'AUTHORITATIVE_PAYMENT_NOT_FOUND'],
    ['failed record', { status: 'FAILED' }, 'PAYMENT_NOT_PENDING'],
  ])('rejects %s without activation', async (_name, overrides, reason) => {
    const { user } = await fixture(overrides);
    const result = await service.settle({ orderId: _name === 'unknown order' ? 'other_order' : 'order_fixture', paymentId: 'pay_fixture', userId: user._id.toString() });
    expect(result).toEqual({ settled: false, reason });
    expect((await User.findById(user._id).lean())?.accountVerification?.feePaid).not.toBe(true);
  });

  it('rejects an order owned by another user', async () => {
    const { user } = await fixture();
    const other = await User.create({ email: `other-${Date.now()}@example.invalid`, passwordHash: 'synthetic', emailVerified: true });
    const result = await service.settle({ orderId: 'order_fixture', paymentId: 'pay_fixture', userId: other._id.toString() });
    expect(result).toEqual({ settled: false, reason: 'PAYMENT_OWNER_MISMATCH' });
    expect((await User.findById(user._id).lean())?.accountVerification?.feePaid).not.toBe(true);
  });

  it('rejects a second payment id for an already paid order', async () => {
    const { user } = await fixture({ status: 'PAID', razorpayPaymentId: 'pay_original' });
    const result = await service.settle({ orderId: 'order_fixture', paymentId: 'pay_attacker', userId: user._id.toString() });
    expect(result).toEqual({ settled: false, reason: 'PAYMENT_ALREADY_USED_FOR_DIFFERENT_PAYMENT' });
  });

  it('is idempotent under concurrent duplicate callbacks', async () => {
    const { user } = await fixture();
    const results = await Promise.all(Array.from({ length: 25 }, () => service.settle({ orderId: 'order_fixture', paymentId: 'pay_fixture', userId: user._id.toString() })));
    expect(results.every((result) => result.settled)).toBe(true);
    expect(results.filter((result) => result.settled && !result.alreadySettled)).toHaveLength(1);
    expect((await Payment.findOne({ razorpayOrderId: 'order_fixture' }).lean())?.status).toBe('PAID');
  });
});
