import { Body, Controller, Get, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { connectToDatabase, Payment, User } from '../../database';
import { createAuditLog } from '../../common/audit';
import { createNotification } from '../notifications/notifications.service';
import { isAccountVerified } from '../auth/authorization.service';
import { VerifiedEmailGuard } from '../../common/guards/auth.guards';
import { RateLimitService } from '../../common/guards/rate-limit.service';
import { SessionService } from '../auth/session.service';
import { createRazorpayOrder, fetchRazorpayOrderPayments, fetchRazorpayPayment, verifyRazorpaySignature } from '../../integrations/razorpay';

@Controller('api/account-verification')
@UseGuards(VerifiedEmailGuard)
export class AccountVerificationController {
  constructor(
    private readonly rateLimit: RateLimitService,
    private readonly sessions: SessionService,
  ) {}

  @Post('create-order')
  async createOrder(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const sessionUser = req.authUser!;
    const limited = this.rateLimit.check('create_order', sessionUser.userId);
    if (!limited.allowed) return this.response(res, 429, { error: 'Too many order requests. Please wait a moment.' });
    await connectToDatabase();
    const dbUser = await User.findById(sessionUser.userId);
    if (!dbUser) return this.response(res, 404, { error: 'User account not found' });
    if (isAccountVerified(dbUser)) return { verified: true, message: 'Account is already verified.' };
    const cutoff = new Date(Date.now() - 15 * 60 * 1000);
    const existing = await Payment.findOne({ userId: dbUser._id, type: 'account_verification', status: 'PENDING', createdAt: { $gte: cutoff } }).sort({ createdAt: -1 });
    if (existing?.razorpayOrderId) return this.orderResponse(dbUser, existing.razorpayOrderId);
    const order = await createRazorpayOrder({ amountPaise: 3000, currency: 'INR', receipt: `act_ver_${dbUser._id.toString().slice(-6)}_${Date.now().toString().slice(-6)}`, notes: { userId: dbUser._id.toString(), userEmail: dbUser.email, type: 'ACCOUNT_VERIFICATION' } });
    await Payment.create({ userId: dbUser._id, amount: 30, amountPaise: 3000, currency: 'INR', status: 'PENDING', type: 'account_verification', razorpayOrderId: order.id, notes: 'One-time account verification payment', metadata: { receipt: order.receipt, ip: this.ip(req), userAgent: req.get('user-agent') } });
    await User.findByIdAndUpdate(dbUser._id, { $set: { 'accountVerification.razorpayOrderId': order.id, 'accountVerification.status': 'PENDING' } });
    await createAuditLog({ userId: dbUser._id.toString(), actorId: dbUser._id.toString(), actorRole: 'customer', action: 'ACCOUNT_VERIFICATION_ORDER_CREATED', entityType: 'Payment', entityId: order.id, metadata: { orderId: order.id, amountPaise: 3000, currency: 'INR' }, ip: this.ip(req), userAgent: req.get('user-agent') || undefined });
    return this.orderResponse(dbUser, order.id);
  }

  @Post('confirm')
  async confirm(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown) {
    const sessionUser = req.authUser!;
    await connectToDatabase();
    const input = body as Record<string, unknown>;
    const orderId = String(input.razorpayOrderId || '');
    const paymentId = String(input.razorpayPaymentId || '');
    const signature = String(input.razorpaySignature || '');
    if (!orderId || !paymentId || !signature) return this.response(res, 400, { error: 'Missing required payment verification parameters.' });
    if (!verifyRazorpaySignature(orderId, paymentId, signature)) {
      await createAuditLog({ userId: sessionUser.userId, actorId: sessionUser.userId, actorRole: sessionUser.role, action: 'ACCOUNT_VERIFICATION_PAYMENT_FAILED', entityType: 'Payment', entityId: orderId, metadata: { orderId, paymentId, reason: 'INVALID_SIGNATURE' }, ip: this.ip(req), userAgent: req.get('user-agent') || undefined });
      return this.response(res, 400, { error: 'Payment signature verification failed.' });
    }
    let payment;
    try { payment = await fetchRazorpayPayment(paymentId); } catch { return this.response(res, 502, { error: 'Unable to verify payment with Razorpay. Please try checking status in a moment.' }); }
    if (!payment) return this.response(res, 404, { error: 'Payment record not found on Razorpay.' });
    if (payment.order_id && payment.order_id !== orderId) return this.response(res, 400, { error: 'Payment order mismatch.' });
    if (payment.amount !== 3000 || payment.currency !== 'INR') return this.response(res, 400, { error: 'Payment amount or currency mismatch.' });
    if (payment.status !== 'captured' && payment.status !== 'authorized') return this.response(res, 400, { error: `Payment is not in captured status (current status: ${payment.status}).` });
    const paidAt = new Date();
    const updatedUser = await User.findOneAndUpdate({ _id: sessionUser.userId }, { $set: { accountVerification: { feePaid: true, amountPaid: 30, currency: 'INR', paidAt, razorpayOrderId: orderId, razorpayPaymentId: paymentId, verificationMethod: 'RAZORPAY', status: 'VERIFIED' }, accountRegistrationPaid: true, accountRegistrationPaidAt: paidAt, onboardingStage: 'ACTIVE' } }, { returnDocument: 'after' });
    if (!updatedUser) return this.response(res, 404, { error: 'User account could not be updated.' });
    await Payment.findOneAndUpdate({ razorpayOrderId: orderId }, { $set: { userId: sessionUser.userId, amount: 30, amountPaise: 3000, currency: 'INR', status: 'PAID', type: 'account_verification', razorpayPaymentId: paymentId, razorpaySignature: signature, razorpaySignatureVerified: true, paidAt, notes: 'Account verification payment (Verified)' } }, { upsert: true });
    try {
      const session = await this.sessions.getSession(req, res);
      if (session.userId === sessionUser.userId) {
        session.accountVerified = true;
        await session.save();
      }
    } catch { /* database state remains authoritative */ }
    await createAuditLog({ userId: sessionUser.userId, actorId: sessionUser.userId, actorRole: sessionUser.role, action: 'ACCOUNT_VERIFICATION_PAYMENT_SUCCEEDED', entityType: 'Payment', entityId: orderId, metadata: { orderId, paymentId, amountPaise: 3000, currency: 'INR' }, ip: this.ip(req), userAgent: req.get('user-agent') || undefined });
    await createAuditLog({ userId: sessionUser.userId, actorId: sessionUser.userId, actorRole: sessionUser.role, action: 'ACCOUNT_VERIFICATION_COMPLETED', entityType: 'User', entityId: sessionUser.userId, metadata: { paidAt, orderId, paymentId }, ip: this.ip(req), userAgent: req.get('user-agent') || undefined });
    await createNotification({ userId: sessionUser.userId, type: 'PAYMENT_RECEIVED', title: 'Account Activated', body: 'Your account verification payment was received. You have full access to LCS.', link: '/dashboard' });
    return { success: true, verified: true, message: 'Account verified successfully.' };
  }

  @Get('status')
  async status(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const sessionUser = req.authUser!;
    await connectToDatabase();
    const dbUser = await User.findById(sessionUser.userId);
    if (!dbUser) return this.response(res, 404, { error: 'User account not found' });
    if (isAccountVerified(dbUser)) return { verified: true, status: 'VERIFIED', message: 'Account is verified and active.' };
    const pending = await Payment.findOne({ userId: dbUser._id, type: 'account_verification', status: 'PENDING' }).sort({ createdAt: -1 });
    if (pending?.razorpayOrderId) {
      try {
        const payments = await fetchRazorpayOrderPayments(pending.razorpayOrderId);
        const successful = payments.items?.find((item) => (item.status === 'captured' || item.status === 'authorized') && item.amount === 3000);
        if (successful) {
          const paidAt = new Date();
          await User.findByIdAndUpdate(dbUser._id, { $set: { accountVerification: { feePaid: true, amountPaid: 30, currency: 'INR', paidAt, razorpayOrderId: pending.razorpayOrderId, razorpayPaymentId: successful.id, verificationMethod: 'RAZORPAY', status: 'VERIFIED' }, accountRegistrationPaid: true, accountRegistrationPaidAt: paidAt, onboardingStage: 'ACTIVE' } });
          await Payment.findByIdAndUpdate(pending._id, { $set: { status: 'PAID', razorpayPaymentId: successful.id, paidAt, notes: 'Reconciled via Status Check API' } });
          try {
            const session = await this.sessions.getSession(req, res);
            if (session.userId === sessionUser.userId) {
              session.accountVerified = true;
              await session.save();
            }
          } catch { /* database state remains authoritative */ }
          await createNotification({ userId: sessionUser.userId, type: 'PAYMENT_RECEIVED', title: 'Account Activated', body: 'Your account verification payment was reconciled. You have full access to LCS.', link: '/dashboard' });
          return { verified: true, status: 'VERIFIED', message: 'Payment found and verified! Your account is now active.' };
        }
      } catch { /* leave the payment pending for a later status check */ }
    }
    return { verified: false, status: dbUser.accountVerification?.status || 'UNPAID', message: 'Account verification payment is pending.' };
  }

  private orderResponse(user: any, orderId: string) { return { orderId, amountPaise: 3000, currency: 'INR', keyId: process.env.RAZORPAY_KEY_ID, user: { name: user.profile?.fullName || '', email: user.email, phone: user.profile?.phone || '' } }; }
  private ip(req: Request) { return req.get('x-forwarded-for')?.split(',')[0]?.trim() || req.ip || 'unknown'; }
  private response<T>(res: Response, code: number, body: T) { res.status(code); return body; }
}

