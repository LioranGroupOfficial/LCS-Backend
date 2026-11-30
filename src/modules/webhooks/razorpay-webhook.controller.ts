import { Controller, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { connectToDatabase, Invoice, Payment, User } from '../../database';
import { verifyWebhookSignature } from '../../integrations/razorpay';
import { createAuditLog } from '../../common/audit';

@Controller('api/webhooks/razorpay')
export class RazorpayWebhookController {
  @Post()
  async receive(@Req() req: Request, @Res() res: Response) {
    try {
      const rawBodyBuffer = (req as Request & { rawBody?: Buffer }).rawBody; const signature = req.get('x-razorpay-signature');
      if (!signature) return res.status(400).json({ error: 'Missing webhook signature' });
      if (!rawBodyBuffer) return res.status(400).json({ error: 'Raw webhook body unavailable' });
      const rawBody = rawBodyBuffer.toString('utf8');
      if (!verifyWebhookSignature(rawBody, signature)) return res.status(400).json({ error: 'Invalid webhook signature' });
      const event = JSON.parse(rawBody); const eventType = event.event; const payload = event.payload || {}; await connectToDatabase();
      if (eventType === 'payment.captured' || eventType === 'order.paid') {
        const paymentEntity = payload.payment?.entity; const orderEntity = payload.order?.entity; const orderId = paymentEntity?.order_id || orderEntity?.id; const paymentId = paymentEntity?.id; const notes = paymentEntity?.notes || orderEntity?.notes || {};
        if (orderId) {
          const payment = await Payment.findOne({ razorpayOrderId: orderId }); if (payment && payment.status !== 'PAID') { payment.status = 'PAID'; payment.razorpayPaymentId = paymentId; payment.paidAt = new Date(); payment.razorpaySignatureVerified = true; await payment.save(); }
          const isAccountVerification = notes?.type === 'ACCOUNT_VERIFICATION' || payment?.type === 'account_verification'; const userId = notes?.userId || payment?.userId?.toString();
          if (isAccountVerification && userId) { const user = await User.findById(userId); if (user && !user.accountVerification?.feePaid) { const paidAt = new Date(); user.accountVerification = { feePaid: true, amountPaid: 30, currency: 'INR', paidAt, razorpayOrderId: orderId, razorpayPaymentId: paymentId, verificationMethod: 'RAZORPAY', status: 'VERIFIED' }; user.accountRegistrationPaid = true; user.accountRegistrationPaidAt = paidAt; user.onboardingStage = 'ACTIVE'; await user.save(); await createAuditLog({ userId, actorId: userId, actorRole: 'system', action: 'ACCOUNT_VERIFICATION_WEBHOOK_RECEIVED', entityType: 'User', entityId: userId, metadata: { orderId, paymentId, event: eventType } }); await createAuditLog({ userId, actorId: userId, actorRole: 'system', action: 'ACCOUNT_VERIFICATION_PAYMENT_SUCCEEDED', entityType: 'Payment', entityId: orderId, metadata: { orderId, paymentId, amountPaise: 3000 } }); await createAuditLog({ userId, actorId: userId, actorRole: 'system', action: 'ACCOUNT_VERIFICATION_COMPLETED', entityType: 'User', entityId: userId, metadata: { orderId, paymentId, via: 'WEBHOOK' } }); } }
          const invoiceId = notes?.invoiceId; if (invoiceId) { const invoice = await Invoice.findById(invoiceId); if (invoice && invoice.status !== 'PAID') { const updated = await Invoice.findOneAndUpdate({ _id: invoice._id, status: { $ne: 'PAID' } }, { $set: { status: 'PAID', paidAt: new Date(), paymentTransactionReference: paymentId, razorpayOrderId: orderId, razorpayPaymentId: paymentId } }, { returnDocument: 'after' }); if (updated) await createAuditLog({ userId: invoice.customerId.toString(), action: 'INVOICE_PAID_WEBHOOK', entityType: 'INVOICE', entityId: invoice._id.toString(), metadata: { orderId, paymentId, amountPaise: invoice.totalPaise } }); } }
        }
      } else if (eventType === 'payment.failed') { const paymentEntity = payload.payment?.entity; const orderId = paymentEntity?.order_id; if (orderId) { const payment = await Payment.findOneAndUpdate({ razorpayOrderId: orderId }, { status: 'FAILED', notes: paymentEntity?.error_description }); if (payment && (payment.type === 'account_verification' || paymentEntity?.notes?.type === 'ACCOUNT_VERIFICATION')) { const userId = paymentEntity?.notes?.userId || payment.userId?.toString(); if (userId) await createAuditLog({ userId, actorId: userId, actorRole: 'system', action: 'ACCOUNT_VERIFICATION_PAYMENT_FAILED', entityType: 'Payment', entityId: orderId, metadata: { orderId, error: paymentEntity?.error_description } }); } } }
      return res.json({ status: 'ok', received: true });
    } catch (error) { return res.status(500).json({ error: error instanceof Error ? error.message : 'Webhook error' }); }
  }
}
