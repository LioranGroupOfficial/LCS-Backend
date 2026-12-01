import { Controller, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { connectToDatabase, Invoice, Payment } from '../../database';
import { verifyWebhookSignature } from '../../integrations/razorpay';
import { createAuditLog } from '../../common/audit';
import { AccountVerificationPaymentService } from '../payments/account-verification-payment.service';
import { ACCOUNT_VERIFICATION_AMOUNT_PAISE, ACCOUNT_VERIFICATION_CURRENCY, isCapturedAccountVerificationPayment, isCapturedPayment, isAuthoritativeAccountVerificationRecord } from '../payments/payment-policy';

@Controller('api/webhooks/razorpay')
export class RazorpayWebhookController {
  constructor(private readonly settlement: AccountVerificationPaymentService) {}

  @Post()
  async receive(@Req() req: Request, @Res() res: Response) {
    try {
      const rawBodyBuffer = (req as Request & { rawBody?: Buffer }).rawBody;
      const signature = req.get('x-razorpay-signature');
      if (!signature) return res.status(400).json({ error: 'Missing webhook signature' });
      if (!rawBodyBuffer) return res.status(400).json({ error: 'Raw webhook body unavailable' });
      const rawBody = rawBodyBuffer.toString('utf8');
      if (!verifyWebhookSignature(rawBody, signature)) return res.status(400).json({ error: 'Invalid webhook signature' });

      const event = JSON.parse(rawBody) as Record<string, any>;
      const eventType = event.event;
      const payload = event.payload || {};
      await connectToDatabase();

      if (eventType === 'payment.captured' || eventType === 'order.paid') {
        const paymentEntity = payload.payment?.entity;
        const orderId = paymentEntity?.order_id;
        const paymentId = paymentEntity?.id;
        if (!orderId || !paymentId) return res.status(400).json({ error: 'Webhook payment identity is incomplete' });

        const payment = await Payment.findOne({ razorpayOrderId: orderId }).lean();
        if (!payment) return res.status(202).json({ status: 'ignored', reason: 'Unknown payment order' });

        if (payment.type === 'account_verification') {
          if (!isAuthoritativeAccountVerificationRecord(payment) || !isCapturedAccountVerificationPayment(paymentEntity, orderId)) {
            return res.status(400).json({ error: 'Webhook payment does not match the authoritative account-verification order' });
          }
          const settled = await this.settlement.settle({ orderId, paymentId, userId: payment.userId.toString() });
          if (!settled.settled) return res.status(400).json({ error: 'Webhook payment could not be settled' });
          if (!settled.alreadySettled) {
            await createAuditLog({ userId: payment.userId.toString(), actorId: payment.userId.toString(), actorRole: 'system', action: 'ACCOUNT_VERIFICATION_WEBHOOK_RECEIVED', entityType: 'Payment', entityId: orderId, metadata: { orderId, paymentId, amountPaise: ACCOUNT_VERIFICATION_AMOUNT_PAISE, currency: ACCOUNT_VERIFICATION_CURRENCY, event: eventType } });
          }
        } else if (payment.type === 'invoice') {
          const invoice = payment.invoiceId ? await Invoice.findById(payment.invoiceId).lean() : null;
          const invoiceCurrency = invoice?.currency || 'INR';
          if (!invoice || payment.userId.toString() !== invoice.customerId.toString() || payment.amountPaise !== invoice.totalPaise || payment.currency !== invoiceCurrency || !isCapturedPayment(paymentEntity, orderId, invoice.totalPaise, invoiceCurrency)) {
            return res.status(400).json({ error: 'Webhook payment does not match the authoritative invoice' });
          }
          if (payment.status === 'PAID' && payment.razorpayPaymentId && payment.razorpayPaymentId !== paymentId) {
            return res.status(409).json({ error: 'Invoice is already settled with a different payment' });
          }
          const paymentUpdated = await Payment.updateOne({ _id: payment._id, status: { $in: ['PENDING', 'SUBMITTED'] }, invoiceId: invoice._id, userId: invoice.customerId, razorpayOrderId: orderId }, { $set: { status: 'PAID', razorpayPaymentId: paymentId, razorpaySignatureVerified: true, paidAt: new Date(), transactionReference: paymentId } });
          if (paymentUpdated.matchedCount !== 1 && payment.status !== 'PAID') return res.status(409).json({ error: 'Webhook payment is already being reconciled' });
          const updated = await Invoice.updateOne({ _id: invoice._id, status: { $ne: 'PAID' } }, { $set: { status: 'PAID', paidAt: new Date(), paymentTransactionReference: paymentId, razorpayOrderId: orderId, razorpayPaymentId: paymentId } });
          if (updated.matchedCount === 1) await createAuditLog({ userId: invoice.customerId.toString(), action: 'INVOICE_PAID_WEBHOOK', entityType: 'INVOICE', entityId: invoice._id.toString(), metadata: { orderId, paymentId, amountPaise: invoice.totalPaise } });
        }
      } else if (eventType === 'payment.failed') {
        const paymentEntity = payload.payment?.entity;
        const orderId = paymentEntity?.order_id;
        if (orderId) await Payment.updateOne({ razorpayOrderId: orderId, status: { $in: ['PENDING', 'SUBMITTED'] } }, { $set: { status: 'FAILED', notes: String(paymentEntity?.error_description || 'Payment failed').slice(0, 500) } });
      }
      return res.json({ status: 'ok', received: true });
    } catch {
      return res.status(500).json({ error: 'Webhook processing failed' });
    }
  }
}
