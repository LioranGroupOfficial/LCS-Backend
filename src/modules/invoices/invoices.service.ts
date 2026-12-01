import { Injectable } from '@nestjs/common';
import { connectToDatabase, Invoice, Payment } from '../../database';
import { createAuditLog } from '../../common/audit';
import { createNotification } from '../notifications/notifications.service';
import { sendEmail, paymentReceiptTemplate } from '../../integrations/email';
import { formatPaiseToRupees } from '../billing/plans';
import { createRazorpayOrder, fetchRazorpayPayment, verifyRazorpaySignature } from '../../integrations/razorpay';
import { isCapturedPayment } from '../payments/payment-policy';
import { generateSecureToken } from '../../common/crypto';

@Injectable()
export class InvoicesService {
  async createCheckoutOrder(invoiceId: string, actorId: string, isAdmin = false) {
    await connectToDatabase();
    const invoice = await Invoice.findById(invoiceId);
    if (!invoice) throw new Error('INVOICE_NOT_FOUND');
    if (!isAdmin && invoice.customerId.toString() !== actorId) throw new Error('INVOICE_FORBIDDEN');
    if (invoice.status === 'PAID') throw new Error('INVOICE_ALREADY_PAID');
    if (invoice.status === 'VOID') throw new Error('INVOICE_VOID');
    if (invoice.totalPaise <= 0) { invoice.status = 'PAID'; invoice.paidAt = new Date(); await invoice.save(); return { success: true, alreadyPaid: true, message: 'Invoice marked as paid ($0 total)' }; }
    if (!Number.isInteger(invoice.totalPaise) || invoice.totalPaise <= 0 || (invoice.currency || 'INR') !== 'INR') throw new Error('INVOICE_AMOUNT_INVALID');
    const existing = await Payment.findOne({ invoiceId: invoice._id, userId: invoice.customerId, type: 'invoice', status: { $in: ['PENDING', 'SUBMITTED'] } }).sort({ createdAt: -1 }).lean();
    if (existing?.razorpayOrderId) return { success: true, orderId: existing.razorpayOrderId, amountPaise: existing.amountPaise, currency: 'INR', keyId: process.env.RAZORPAY_KEY_ID };
    if (invoice.razorpayOrderId) throw new Error('PAYMENT_ORDER_NOT_REGISTERED');

    // Claim checkout creation in the database before calling Razorpay. This
    // prevents two application instances from creating two payable orders for
    // the same invoice when requests arrive concurrently.
    const lockId = generateSecureToken(16);
    const lockNow = new Date();
    const lockExpiry = new Date(lockNow.getTime() - 2 * 60 * 1000);
    const claimed = await Invoice.findOneAndUpdate(
      {
        _id: invoice._id,
        status: { $in: ['OPEN', 'OVERDUE'] },
        razorpayOrderId: { $exists: false },
        $or: [{ checkoutLockAt: { $exists: false } }, { checkoutLockAt: { $lt: lockExpiry } }],
      },
      { $set: { checkoutLockId: lockId, checkoutLockAt: lockNow } },
      { returnDocument: 'after' },
    );
    if (!claimed) throw new Error('CHECKOUT_IN_PROGRESS');

    try {
      const order = await createRazorpayOrder({ amountPaise: invoice.totalPaise, currency: 'INR', receipt: invoice.invoiceNumber, notes: { invoiceId: invoice._id.toString(), invoiceNumber: invoice.invoiceNumber, customerId: invoice.customerId.toString() } });
      if (order.amount !== invoice.totalPaise || order.currency !== 'INR') throw new Error('PAYMENT_ORDER_MISMATCH');
      await Payment.create({ userId: invoice.customerId, invoiceId: invoice._id, amount: invoice.totalPaise / 100, amountPaise: invoice.totalPaise, currency: 'INR', status: 'PENDING', type: 'invoice', razorpayOrderId: order.id, notes: 'Invoice payment order' });
      const linked = await Invoice.updateOne({ _id: invoice._id, checkoutLockId: lockId, status: { $in: ['OPEN', 'OVERDUE'] }, razorpayOrderId: { $exists: false } }, { $set: { razorpayOrderId: order.id }, $unset: { checkoutLockId: 1, checkoutLockAt: 1 } });
      if (linked.matchedCount !== 1) throw new Error('CHECKOUT_LINK_FAILED');
      return { success: true, orderId: order.id, amountPaise: order.amount, currency: order.currency, keyId: process.env.RAZORPAY_KEY_ID };
    } catch (error) {
      await Invoice.updateOne({ _id: invoice._id, checkoutLockId: lockId }, { $unset: { checkoutLockId: 1, checkoutLockAt: 1 } });
      throw error;
    }
  }

  async verifyCheckoutPayment(invoiceId: string, actorId: string, isAdmin: boolean, input: { razorpay_order_id?: string; razorpay_payment_id?: string; razorpay_signature?: string }) {
    const orderId = String(input.razorpay_order_id || ''); const paymentId = String(input.razorpay_payment_id || ''); const signature = String(input.razorpay_signature || '');
    if (!orderId || !paymentId || !signature) throw new Error('PAYMENT_SIGNATURE_PARAMETERS_MISSING');
    if (!verifyRazorpaySignature(orderId, paymentId, signature)) throw new Error('PAYMENT_SIGNATURE_INVALID');
    await connectToDatabase(); const gatewayPayment = await fetchRazorpayPayment(paymentId);
    const invoice = await Invoice.findById(invoiceId); if (!invoice) throw new Error('INVOICE_NOT_FOUND');
    if (!isAdmin && invoice.customerId.toString() !== actorId) throw new Error('INVOICE_FORBIDDEN');
    if (invoice.status === 'PAID') return { success: true, message: 'Invoice already paid' };
    const currency = invoice.currency || 'INR';
    if (!Number.isInteger(invoice.totalPaise) || invoice.totalPaise <= 0 || currency !== 'INR' || !isCapturedPayment(gatewayPayment, orderId, invoice.totalPaise, currency)) throw new Error('PAYMENT_AMOUNT_OR_CAPTURE_INVALID');
    const payment = await Payment.findOne({ razorpayOrderId: orderId, invoiceId: invoice._id, userId: invoice.customerId, type: 'invoice', amountPaise: invoice.totalPaise, currency, status: { $in: ['PENDING', 'SUBMITTED'] } });
    if (!payment) throw new Error('PAYMENT_ORDER_NOT_REGISTERED');
    const paymentUpdated = await Payment.updateOne({ _id: payment._id, status: { $in: ['PENDING', 'SUBMITTED'] }, razorpayOrderId: orderId, invoiceId: invoice._id, userId: invoice.customerId }, { $set: { status: 'PAID', razorpayPaymentId: paymentId, razorpaySignature: signature, razorpaySignatureVerified: true, paidAt: new Date(), transactionReference: paymentId } });
    if (paymentUpdated.matchedCount !== 1) return { success: true, message: 'Invoice already paid' };
    const updated = await Invoice.updateOne({ _id: invoice._id, status: { $ne: 'PAID' } }, { $set: { status: 'PAID', paidAt: new Date(), paymentTransactionReference: paymentId, razorpayOrderId: orderId, razorpayPaymentId: paymentId } });
    if (updated.matchedCount !== 1) {
      const current = await Invoice.findById(invoice._id).lean();
      if (current?.status === 'PAID') return { success: true, message: 'Invoice already paid' };
      throw new Error('INVOICE_SETTLEMENT_INCOMPLETE');
    }
    if (updated.matchedCount === 1) {
      await createAuditLog({ userId: actorId, action: 'PAYMENT_CAPTURED', entityType: 'INVOICE', entityId: invoice._id.toString(), metadata: { invoiceNumber: invoice.invoiceNumber, amountPaise: invoice.totalPaise, razorpayPaymentId: paymentId } });
      await createNotification({ userId: invoice.customerId.toString(), type: 'PAYMENT_RECEIVED', title: 'Invoice Paid Successfully', body: `Payment of ${formatPaiseToRupees(invoice.totalPaise)} for invoice ${invoice.invoiceNumber} has been received.`, link: '/billing' });
      if (invoice.customerEmail) await sendEmail({ to: invoice.customerEmail, subject: `Payment Receipt: ${invoice.invoiceNumber}`, html: paymentReceiptTemplate({ invoiceNumber: invoice.invoiceNumber, amountFormatted: formatPaiseToRupees(invoice.totalPaise), transactionRef: paymentId, dateFormatted: new Date().toLocaleDateString('en-IN') }) });
    }
    return { success: true, message: 'Payment verified and invoice marked as paid' };
  }

  async markPaid(invoiceId: string, adminId: string, reference?: string) {
    await connectToDatabase(); const invoice = await Invoice.findById(invoiceId); if (!invoice) throw new Error('INVOICE_NOT_FOUND'); if (invoice.status === 'PAID') throw new Error('INVOICE_ALREADY_PAID');
    const transactionReference = reference || `MANUAL-${Date.now()}`;
    const payment = await Payment.create({ userId: invoice.customerId, invoiceId: invoice._id, amount: invoice.totalPaise / 100, amountPaise: invoice.totalPaise, currency: invoice.currency || 'INR', status: 'SUBMITTED', type: 'invoice', paidAt: new Date(), transactionReference, notes: 'Administrative manual settlement' });
    const updated = await Invoice.updateOne({ _id: invoice._id, status: { $ne: 'PAID' } }, { $set: { status: 'PAID', paidAt: new Date(), paymentTransactionReference: transactionReference } });
    if (updated.matchedCount !== 1) { await Payment.updateOne({ _id: payment._id, status: 'SUBMITTED' }, { $set: { status: 'FAILED', notes: 'Invoice was already settled by another operation.' } }); throw new Error('INVOICE_ALREADY_PAID'); }
    await Payment.updateOne({ _id: payment._id, status: 'SUBMITTED' }, { $set: { status: 'PAID' } });
    await createAuditLog({ userId: adminId, action: 'PAYMENT_CAPTURED', entityType: 'INVOICE', entityId: invoice._id.toString(), metadata: { invoiceNumber: invoice.invoiceNumber, reference: transactionReference, manual: true } });
    await createNotification({ userId: invoice.customerId.toString(), type: 'PAYMENT_RECEIVED', title: 'Invoice Marked as Paid', body: `Your invoice ${invoice.invoiceNumber} for ${formatPaiseToRupees(invoice.totalPaise)} has been marked as paid.`, link: '/billing' });
    return { success: true, message: 'Invoice marked as paid' };
  }

  async voidInvoice(invoiceId: string, adminId: string, reason?: string) {
    await connectToDatabase(); const invoice = await Invoice.findById(invoiceId); if (!invoice) throw new Error('INVOICE_NOT_FOUND'); if (invoice.status === 'PAID') throw new Error('INVOICE_PAID_CANNOT_VOID'); invoice.status = 'VOID'; await invoice.save(); await createAuditLog({ userId: adminId, action: 'INVOICE_VOIDED', entityType: 'INVOICE', entityId: invoice._id.toString(), metadata: { invoiceNumber: invoice.invoiceNumber, action: 'VOID', reason: reason || 'Voided by administrator' } }); return { success: true, message: 'Invoice voided successfully' };
  }
}
