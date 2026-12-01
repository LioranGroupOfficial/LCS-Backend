import { Injectable } from '@nestjs/common';
import { connectToDatabase, Payment, User } from '../../database';
import { isMemoryModeEnabled } from '../../database/adapter';
import { ACCOUNT_VERIFICATION_AMOUNT_RUPEES, ACCOUNT_VERIFICATION_AMOUNT_PAISE, ACCOUNT_VERIFICATION_CURRENCY, isAuthoritativeAccountVerificationRecord } from './payment-policy';

export type SettlementFailure =
  | 'AUTHORITATIVE_PAYMENT_NOT_FOUND'
  | 'PAYMENT_OWNER_MISMATCH'
  | 'PAYMENT_ALREADY_USED_FOR_DIFFERENT_PAYMENT'
  | 'PAYMENT_NOT_PENDING';

export type SettlementResult =
  | { settled: true; alreadySettled: boolean }
  | { settled: false; reason: SettlementFailure };

/**
 * The payment record created by this backend is the authority for ownership,
 * price, and currency. Razorpay data can prove capture, but cannot select the
 * user or create a new account-verification entitlement by itself.
 */
@Injectable()
export class AccountVerificationPaymentService {
  private readonly locks = new Map<string, Promise<void>>();

  async settle(input: {
    orderId: string;
    paymentId: string;
    userId: string;
    signature?: string;
  }): Promise<SettlementResult> {
    const prior = this.locks.get(input.orderId) || Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    const queued = prior.then(() => current);
    this.locks.set(input.orderId, queued);
    await prior;
    try {
      return await this.settleUnlocked(input);
    } finally {
      release();
      if (this.locks.get(input.orderId) === queued) this.locks.delete(input.orderId);
    }
  }

  private async settleUnlocked(input: {
    orderId: string;
    paymentId: string;
    userId: string;
    signature?: string;
  }): Promise<SettlementResult> {
    if (!isMemoryModeEnabled()) await connectToDatabase();
    const record = await Payment.findOne({
      razorpayOrderId: input.orderId,
      type: 'account_verification',
      amountPaise: ACCOUNT_VERIFICATION_AMOUNT_PAISE,
      currency: ACCOUNT_VERIFICATION_CURRENCY,
    });
    if (!record || !isAuthoritativeAccountVerificationRecord(record)) {
      return { settled: false, reason: 'AUTHORITATIVE_PAYMENT_NOT_FOUND' };
    }
    if (record.userId.toString() !== input.userId) {
      return { settled: false, reason: 'PAYMENT_OWNER_MISMATCH' };
    }
    const paymentReuse = await Payment.findOne({ razorpayPaymentId: input.paymentId, _id: { $ne: record._id } }).lean();
    if (paymentReuse) {
      return { settled: false, reason: 'PAYMENT_ALREADY_USED_FOR_DIFFERENT_PAYMENT' };
    }
    if (record.status === 'PAID') {
      return record.razorpayPaymentId === input.paymentId
        ? this.activateUser(input, true)
        : { settled: false, reason: 'PAYMENT_ALREADY_USED_FOR_DIFFERENT_PAYMENT' };
    }
    if (record.status !== 'PENDING' && record.status !== 'SUBMITTED') {
      return { settled: false, reason: 'PAYMENT_NOT_PENDING' };
    }

    const updated = await Payment.updateOne(
      {
        _id: record._id,
        userId: input.userId,
        type: 'account_verification',
        amountPaise: ACCOUNT_VERIFICATION_AMOUNT_PAISE,
        currency: ACCOUNT_VERIFICATION_CURRENCY,
        status: { $in: ['PENDING', 'SUBMITTED'] },
      },
      {
        $set: {
          status: 'PAID',
          razorpayPaymentId: input.paymentId,
          ...(input.signature ? { razorpaySignature: input.signature } : {}),
          razorpaySignatureVerified: true,
          paidAt: new Date(),
          amount: ACCOUNT_VERIFICATION_AMOUNT_RUPEES,
        },
      },
    );
    if (updated.matchedCount !== 1) {
      const after = await Payment.findById(record._id).lean();
      if (!after || after.status !== 'PAID' || after.razorpayPaymentId !== input.paymentId) {
        return { settled: false, reason: 'PAYMENT_NOT_PENDING' };
      }
    }
    return this.activateUser(input, false);
  }

  private async activateUser(input: { orderId: string; paymentId: string; userId: string }, alreadySettled: boolean): Promise<SettlementResult> {
    const paidAt = new Date();
    const updated = await User.updateOne(
      { _id: input.userId },
      {
        $set: {
          accountVerification: {
            feePaid: true,
            amountPaid: ACCOUNT_VERIFICATION_AMOUNT_RUPEES,
            currency: ACCOUNT_VERIFICATION_CURRENCY,
            paidAt,
            razorpayOrderId: input.orderId,
            razorpayPaymentId: input.paymentId,
            verificationMethod: 'RAZORPAY',
            status: 'VERIFIED',
          },
          accountRegistrationPaid: true,
          accountRegistrationPaidAt: paidAt,
          onboardingStage: 'ACTIVE',
        },
      },
    );
    if (updated.matchedCount !== 1) return { settled: false, reason: 'AUTHORITATIVE_PAYMENT_NOT_FOUND' };
    return { settled: true, alreadySettled };
  }
}
