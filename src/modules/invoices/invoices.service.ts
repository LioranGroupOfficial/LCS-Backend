import { Injectable } from '@nestjs/common';
import { connectToDatabase, Invoice, Payment } from '../../database';
import { createAuditLog } from '../../common/audit';
import { createNotification } from '../notifications/notifications.service';
import { sendEmail, paymentReceiptTemplate } from '../../integrations/email';
import { formatPaiseToRupees } from '../billing/plans';
import { createRazorpayOrder, fetchRazorpayPayment, verifyRazorpaySignature } from '../../integrations/razorpay';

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
    const order = await createRazorpayOrder({ amountPaise: invoice.totalPaise, currency: invoice.currency || 'INR', receipt: invoice.invoiceNumber, notes: { invoiceId: invoice._id.toString(), invoiceNumber: invoice.invoiceNumber, customerId: invoice.customerId.toString() } });
    return { success: true, orderId: order.id, amountPaise: order.amount, currency: order.currency, keyId: process.env.RAZORPAY_KEY_ID };
  }

  async verifyCheckoutPayment(invoiceId: string, actorId: string, isAdmin: boolean, input: { razorpay_order_id?: string; razorpay_payment_id?: string; razorpay_signature?: string }) {
    const orderId = String(input.razorpay_order_id || ''); const paymentId = String(input.razorpay_payment_id || ''); const signature = String(input.razorpay_signature || '');
    if (!orderId || !paymentId || !signature) throw new Error('PAYMENT_SIGNATURE_PARAMETERS_MISSING');
    if (!verifyRazorpaySignature(orderId, paymentId, signature)) throw new Error('PAYMENT_SIGNATURE_INVALID');
    await connectToDatabase(); const gatewayPayment = await fetchRazorpayPayment(paymentId);
    if (gatewayPayment.order_id && gatewayPayment.order_id !== orderId) throw new Error('PAYMENT_ORDER_MISMATCH');
    const invoice = await Invoice.findById(invoiceId); if (!invoice) throw new Error('INVOICE_NOT_FOUND');
    if (!isAdmin && invoice.customerId.toString() !== actorId) throw new Error('INVOICE_FORBIDDEN');
    if (invoice.status === 'PAID') return { success: true, message: 'Invoice already paid' };
    const updated = await Invoice.findOneAndUpdate({ _id: invoice._id, status: { $ne: 'PAID' } }, { $set: { status: 'PAID', paidAt: new Date(), paymentTransactionReference: paymentId, razorpayOrderId: orderId, razorpayPaymentId: paymentId } }, { returnDocument: 'after' });
    if (!updated) return { success: true, message: 'Invoice already paid' };
    const existingPayment = await Payment.findOne({ razorpayPaymentId: paymentId, status: 'PAID' });
    if (!existingPayment) {
      await Payment.create({ userId: invoice.customerId, invoiceId: invoice._id, amount: invoice.totalPaise / 100, amountPaise: invoice.totalPaise, currency: invoice.currency || 'INR', status: 'PAID', type: 'invoice', razorpayOrderId: orderId, razorpayPaymentId: paymentId, razorpaySignature: signature, razorpaySignatureVerified: true, paidAt: new Date(), transactionReference: paymentId });
      await createAuditLog({ userId: actorId, action: 'PAYMENT_CAPTURED', entityType: 'INVOICE', entityId: invoice._id.toString(), metadata: { invoiceNumber: invoice.invoiceNumber, amountPaise: invoice.totalPaise, razorpayPaymentId: paymentId } });
      await createNotification({ userId: invoice.customerId.toString(), type: 'PAYMENT_RECEIVED', title: 'Invoice Paid Successfully', body: `Payment of ${formatPaiseToRupees(invoice.totalPaise)} for invoice ${invoice.invoiceNumber} has been received.`, link: '/billing' });
      if (invoice.customerEmail) await sendEmail({ to: invoice.customerEmail, subject: `Payment Receipt: ${invoice.invoiceNumber}`, html: paymentReceiptTemplate({ invoiceNumber: invoice.invoiceNumber, amountFormatted: formatPaiseToRupees(invoice.totalPaise), transactionRef: paymentId, dateFormatted: new Date().toLocaleDateString('en-IN') }) });
    }
    return { success: true, message: 'Payment verified and invoice marked as paid' };
  }

  async markPaid(invoiceId: string, adminId: string, reference?: string) {
    await connectToDatabase(); const invoice = await Invoice.findById(invoiceId); if (!invoice) throw new Error('INVOICE_NOT_FOUND'); if (invoice.status === 'PAID') throw new Error('INVOICE_ALREADY_PAID');
    const transactionReference = reference || `MANUAL-${Date.now()}`;
    const updated = await Invoice.findOneAndUpdate({ _id: invoice._id, status: { $ne: 'PAID' } }, { $set: { status: 'PAID', paidAt: new Date(), paymentTransactionReference: transactionReference } }, { returnDocument: 'after' });
    if (!updated) throw new Error('INVOICE_ALREADY_PAID');
    await Payment.create({ userId: invoice.customerId, invoiceId: invoice._id, amount: invoice.totalPaise / 100, amountPaise: invoice.totalPaise, currency: invoice.currency || 'INR', status: 'PAID', type: 'invoice', paidAt: new Date(), transactionReference });
    await createAuditLog({ userId: adminId, action: 'PAYMENT_CAPTURED', entityType: 'INVOICE', entityId: invoice._id.toString(), metadata: { invoiceNumber: invoice.invoiceNumber, reference: transactionReference, manual: true } });
    await createNotification({ userId: invoice.customerId.toString(), type: 'PAYMENT_RECEIVED', title: 'Invoice Marked as Paid', body: `Your invoice ${invoice.invoiceNumber} for ${formatPaiseToRupees(invoice.totalPaise)} has been marked as paid.`, link: '/billing' });
    return { success: true, message: 'Invoice marked as paid' };
  }

  async voidInvoice(invoiceId: string, adminId: string, reason?: string) {
    await connectToDatabase(); const invoice = await Invoice.findById(invoiceId); if (!invoice) throw new Error('INVOICE_NOT_FOUND'); if (invoice.status === 'PAID') throw new Error('INVOICE_PAID_CANNOT_VOID'); invoice.status = 'VOID'; await invoice.save(); await createAuditLog({ userId: adminId, action: 'INVOICE_VOIDED', entityType: 'INVOICE', entityId: invoice._id.toString(), metadata: { invoiceNumber: invoice.invoiceNumber, action: 'VOID', reason: reason || 'Voided by administrator' } }); return { success: true, message: 'Invoice voided successfully' };
  }
}
